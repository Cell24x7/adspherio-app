// The SDK's HTTP client (plan 15 S3, R4, C6, F9): URLSession with an ephemeral configuration (no
// cookies, no cache), every call signed over the exact body bytes, a 5 s timeout, one retry on a
// network error, and one retry after fixing the clock offset on `clock_skew`.
import Foundation

/// Answers that carry a reason and the server's time.
protocol ServerAnswer: Sendable {
    init?(json: JSONObject)
    var serverTime: Int64? { get }
    var reason: String? { get }
}

extension InitResponseBody: ServerAnswer {}
extension AdResponseBody: ServerAnswer {}

final class ApiClient: Sendable {
    let server: URL
    let appId: String
    let key: String?
    let userAgent: String
    let clock: ServerClock
    let session: URLSession

    var serverIsHttp: Bool { server.scheme?.lowercased() == "http" }

    init(server: URL, appId: String, key: String?, userAgent: String, clock: ServerClock, protocolClasses: [AnyClass]? = nil) {
        self.server = server
        self.appId = appId
        self.key = key
        self.userAgent = userAgent
        self.clock = clock
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = Contract.Rules.requestTimeout
        configuration.timeoutIntervalForResource = 30
        configuration.waitsForConnectivity = false
        if let protocolClasses { configuration.protocolClasses = protocolClasses }
        session = URLSession(configuration: configuration)
    }

    func url(_ path: String) -> URL {
        var base = server.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        return URL(string: base + path) ?? server
    }

    /// The signed request for `path` (R4). The public test app sends no signature.
    func signedRequest(_ path: String, body: Data, timestampMs: Int64) -> URLRequest {
        var request = URLRequest(url: url(path))
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue(appId, forHTTPHeaderField: Contract.Header.app)
        if let key, !key.isEmpty {
            let ts = String(timestampMs)
            request.setValue(ts, forHTTPHeaderField: Contract.Header.timestamp)
            request.setValue(
                Signer.signature(key: key, timestampMs: ts, method: "POST", path: path, body: body),
                forHTTPHeaderField: Contract.Header.signature)
        }
        return request
    }

    func post(_ path: String, body: Data) async throws -> (status: Int, data: Data) {
        let request = signedRequest(path, body: body, timestampMs: clock.nowMs)
        let (data, response) = try await session.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    /// Init and ad requests: the decoded answer, or the error to give the app.
    func call<Answer: ServerAnswer>(_ path: String, body: Data, as: Answer.Type, retryNetwork: Bool) async -> Result<Answer, AdError> {
        switch await callJSON(path, body: body, retryNetwork: retryNetwork) {
        case let .success(object):
            guard let answer = Answer(json: object) else { return .failure(AdError(.internal, "unreadable answer")) }
            return .success(answer)
        case let .failure(error):
            return .failure(error)
        }
    }

    /// The JSON answer of a signed call, after the clock-skew and network retries.
    func callJSON(_ path: String, body: Data, retryNetwork: Bool) async -> Result<JSONObject, AdError> {
        var networkRetries = retryNetwork ? 1 : 0
        var skewRetries = 1
        while true {
            do {
                let (status, data) = try await post(path, body: body)
                guard let object = ContractJSON.object(data) else {
                    if status == 429 || status >= 500 { return .failure(AdError(.noFill, "server busy (\(status))")) }
                    return .failure(AdError(.internal, "unreadable answer (\(status))"))
                }
                if object.string("reason") == "clock_skew", let serverTime = object.int64("serverTime"), skewRetries > 0 {
                    skewRetries -= 1
                    clock.learn(serverTime: serverTime)
                    Log.info("clock offset fixed from the server's time; retrying once")
                    continue
                }
                return .success(object)
            } catch let error as URLError {
                if error.code == .timedOut { return .failure(AdError(.timeout, "the ad server did not answer in time")) }
                if networkRetries > 0 && error.code != .cancelled {
                    networkRetries -= 1
                    continue
                }
                return .failure(AdError(.network, error.localizedDescription))
            } catch {
                return .failure(AdError(.network, String(describing: error)))
            }
        }
    }

    /// Events (C6): sent, retry later (network, 5xx, 429), or drop (any other answer).
    func sendEvents(_ body: Data) async -> EventQueue.Outcome {
        do {
            let (status, _) = try await post(Contract.Path.events, body: body)
            if (200..<300).contains(status) { return .sent }
            if status == 429 || status >= 500 || status == 0 { return .retry }
            return .drop
        } catch {
            return .retry
        }
    }
}
