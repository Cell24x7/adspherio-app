// Every vector in sdks/contract/v1/vectors (plan 15 C3, S10), and the JSON Schemas' field names.
import XCTest

@testable import Adspherio

final class ContractVectorTests: XCTestCase {
    func testSignatureVectors() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/signatures.json") as? [String: Any])
        let headers = try XCTUnwrap(file["headers"] as? [String: String])
        XCTAssertEqual(headers["app"], Contract.Header.app)
        XCTAssertEqual(headers["timestamp"], Contract.Header.timestamp)
        XCTAssertEqual(headers["signature"], Contract.Header.signature)
        let cases = try XCTUnwrap(file["cases"] as? [[String: String]])
        XCTAssertGreaterThanOrEqual(cases.count, 4)
        for item in cases {
            let name = item["name"] ?? "?"
            let body = Data((item["body"] ?? "").utf8)
            XCTAssertEqual(Signer.sha256Hex(body), item["bodySha256"], name)
            XCTAssertEqual(
                Signer.signingString(
                    timestampMs: item["timestampMs"]!, method: item["method"]!, path: item["path"]!,
                    bodySha256Hex: item["bodySha256"]!),
                item["signingString"], name)
            XCTAssertEqual(
                Signer.signature(
                    key: item["key"]!, timestampMs: item["timestampMs"]!, method: item["method"]!,
                    path: item["path"]!, body: body),
                item["signature"], name)
        }
    }

    /// The client puts the same signature in the headers of the request it sends.
    func testClientSignsTheExactBytes() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/signatures.json") as? [String: Any])
        let item = try XCTUnwrap((file["cases"] as? [[String: String]])?.first)
        let client = ApiClient(
            server: URL(string: "https://ads.adspherio.com")!, appId: "Ab3dEf6hIj9k", key: item["key"],
            userAgent: "AdspherioSDK/1.0.0", clock: ServerClock())
        let request = client.signedRequest(
            item["path"]!, body: Data(item["body"]!.utf8), timestampMs: Int64(item["timestampMs"]!)!)
        XCTAssertEqual(request.url?.absoluteString, "https://ads.adspherio.com\(item["path"]!)")
        XCTAssertEqual(request.value(forHTTPHeaderField: Contract.Header.timestamp), item["timestampMs"])
        XCTAssertEqual(request.value(forHTTPHeaderField: Contract.Header.signature), item["signature"])
        XCTAssertEqual(request.value(forHTTPHeaderField: Contract.Header.app), "Ab3dEf6hIj9k")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(request.httpBody, Data(item["body"]!.utf8))
    }

    func testTestAppSendsNoSignature() {
        let client = ApiClient(
            server: URL(string: "https://ads.adspherio.com/")!, appId: "adsp-test-app", key: nil,
            userAgent: "AdspherioSDK/1.0.0", clock: ServerClock())
        let request = client.signedRequest(Contract.Path.request, body: Data("{}".utf8), timestampMs: 1)
        XCTAssertEqual(request.url?.absoluteString, "https://ads.adspherio.com/ad/v1/app/request")
        XCTAssertNil(request.value(forHTTPHeaderField: Contract.Header.signature))
        XCTAssertNil(request.value(forHTTPHeaderField: Contract.Header.timestamp))
    }

    func testLocationRoundingVectors() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/location-rounding.json") as? [String: Any])
        XCTAssertEqual(file["decimals"] as? Int, Contract.Rules.locationDecimals)
        let cases = try XCTUnwrap(file["cases"] as? [[String: [String: Double]]])
        XCTAssertFalse(cases.isEmpty)
        for item in cases {
            let input = item["in"]!, output = item["out"]!
            XCTAssertEqual(Coordinates.round(input["lat"]!), output["lat"]!, "lat \(input)")
            XCTAssertEqual(Coordinates.round(input["lng"]!), output["lng"]!, "lng \(input)")
        }
    }

    func testUserAgentVectors() throws {
        let cases = try XCTUnwrap(try Vectors.json("vectors/user-agent.json") as? [[String: String]])
        let ios = cases.filter { $0["platform"] == "ios" }
        XCTAssertFalse(ios.isEmpty)
        for item in ios {
            XCTAssertEqual(
                UserAgent.make(
                    sdkVersion: item["sdkVersion"]!, osVersion: item["osVersion"]!,
                    tablet: item["deviceType"] == "tablet"),
                item["userAgent"])
        }
    }

    func testViewabilityVectors() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/viewability.json") as? [String: Any])
        let cases = try XCTUnwrap(file["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 7)
        for item in cases {
            let name = item["name"] as? String ?? "?"
            let samples = (item["samples"] as? [[String: Any]] ?? []).map {
                ViewSample(
                    tMs: $0["tMs"] as! Int, visiblePercent: $0["visiblePercent"] as! Int,
                    foreground: $0["foreground"] as! Bool)
            }
            let expected = item["viewableAtMs"] as? Int
            XCTAssertEqual(
                ViewabilityClock.viewableAt(
                    samples, requiredMs: item["requiredMs"] as! Int,
                    minPercent: item["minPercent"] as? Int ?? Contract.Rules.minVisiblePercent),
                expected, name)
        }
    }

    func testRequestVectors() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/requests.json") as? [String: Any])
        let valid = try XCTUnwrap(file["valid"] as? [[String: Any]])
        let invalid = try XCTUnwrap(file["invalid"] as? [[String: Any]])
        XCTAssertFalse(valid.isEmpty)
        XCTAssertFalse(invalid.isEmpty)
        for item in valid {
            let name = item["name"] as? String ?? "?"
            let body = try XCTUnwrap(TestParse.adRequest(item["body"] as! JSONObject), name)
            XCTAssertTrue(ContractCheck.isValid(body), name)
            // Encoding gives the same JSON back (no field renamed, dropped or added).
            let again = try JSONSerialization.jsonObject(with: ContractJSON.encode(body.json)) as? NSDictionary
            XCTAssertEqual(again, item["body"] as? NSDictionary, name)
        }
        for item in invalid {
            let name = item["name"] as? String ?? "?"
            if let body = TestParse.adRequest(item["body"] as! JSONObject) {
                XCTAssertFalse(ContractCheck.isValid(body), "accepted: \(name)")
            }
        }
    }

    func testResponseVectors() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/responses.json") as? [String: Any])
        XCTAssertGreaterThanOrEqual(file.count, 7)
        for (name, value) in file {
            let answer = try XCTUnwrap(AdResponseBody(json: value as! JSONObject), name)
            XCTAssertNotNil(answer.serverTime, name)
            if answer.fill {
                XCTAssertEqual(answer.expiresInSeconds, Contract.Rules.adExpirySeconds, name)
                XCTAssertNotNil(answer.rules, name)
                switch answer.format {
                case "banner": XCTAssertNotNil(answer.banner, name); XCTAssertNotNil(answer.token, name)
                case "video": XCTAssertNotNil(answer.video, name); XCTAssertEqual(answer.video?.mime, "video/mp4")
                case "native":
                    XCTAssertNil(answer.token, name)
                    XCTAssertFalse(answer.native?.ads.isEmpty ?? true, name)
                default: XCTFail("unknown format in \(name)")
                }
            } else {
                XCTAssertNotNil(answer.reason, name)
                XCTAssertTrue(Contract.serverReasons.contains(answer.reason ?? ""), name)
            }
        }
        let image = try XCTUnwrap(AdResponseBody(json: file["interstitialImage"] as! JSONObject))
        XCTAssertEqual(InterstitialRules.closeAfterMs(image), 2_000)
        XCTAssertEqual(image.interstitial?.minIntervalSeconds, 60)
        let video = try XCTUnwrap(AdResponseBody(json: file["interstitialVideo"] as! JSONObject))
        XCTAssertEqual(InterstitialRules.closeAfterMs(video), 5_000)
        XCTAssertEqual(AdError.fromServer("no_fill").code, .noFill)
        XCTAssertEqual(AdError.fromServer("clock_skew").code, .invalidRequest)
    }

    func testContractEnumsMatch() throws {
        let file = try XCTUnwrap(try Vectors.json("vectors/contract.json") as? [String: Any])
        XCTAssertEqual(file["contractVersion"] as? Int, Contract.version)
        XCTAssertEqual(file["serverReasons"] as? [String], Contract.serverReasons)
        XCTAssertEqual(file["adErrors"] as? [String], AdError.Code.allCases.map(\.rawValue))
        XCTAssertEqual(file["eventTypes"] as? [String], Contract.Event.allCases.map(\.rawValue))
        let paths = try XCTUnwrap(file["paths"] as? [String: String])
        XCTAssertEqual(paths["init"], Contract.Path.initialize)
        XCTAssertEqual(paths["request"], Contract.Path.request)
        XCTAssertEqual(paths["events"], Contract.Path.events)
        XCTAssertEqual(paths["click"], Contract.Path.click)
    }

    /// Every field the SDK sends exists in the JSON Schema, and every required field is sent.
    func testBodiesMatchTheJSONSchemas() throws {
        let app = AppBody(id: "Ab3dEf6hIj9k", bundle: "com.example.cricket", version: "4.2.0")
        let sdk = SdkBody(platform: "ios", version: "1.0.0")
        let install = "3f1c2a7e-9b4d-4c1e-8f2a-6d5b4c3a2e1f"
        let request = AdRequestBody(
            v: 1, app: app, unit: "Unit12345678", sdk: sdk, device: testDevice, install: install,
            slot: SizeBody(w: 320, h: 50), count: 2, loc: LocationBody(lat: 19.07, lng: 72.88, ageS: 10), test: true)
        let initBody = InitRequestBody(v: 1, app: app, sdk: sdk, device: testDevice, install: install)
        let events = EventsBody(
            v: 1, app: app.id, bundle: app.bundle, install: install, sdk: sdk, emu: false, root: false,
            e: [EventItem(t: Fixtures.token, y: "video_view", w: 10)])
        try check(ContractJSON.encode(request.json), schema: "ad-request.schema.json")
        try check(ContractJSON.encode(initBody.json), schema: "init-request.schema.json")
        try check(ContractJSON.encode(events.json), schema: "events-request.schema.json")
    }

    private func check(_ body: Data, schema name: String) throws {
        let schema = try XCTUnwrap(try Vectors.json(name) as? [String: Any])
        let sent = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        try compare(sent, schema: schema, root: schema, at: name)
    }

    private func resolve(_ schema: [String: Any], root: [String: Any]) -> [String: Any] {
        guard let ref = schema["$ref"] as? String, ref.hasPrefix("#/") else { return schema }
        var node: Any = root
        for part in ref.dropFirst(2).split(separator: "/") {
            node = (node as? [String: Any])?[String(part)] ?? [:]
        }
        return node as? [String: Any] ?? schema
    }

    private func compare(_ object: [String: Any], schema: [String: Any], root: [String: Any], at path: String) throws {
        let schema = resolve(schema, root: root)
        let properties = schema["properties"] as? [String: Any] ?? [:]
        for key in object.keys {
            XCTAssertNotNil(properties[key], "\(path).\(key) is not in the schema")
        }
        for key in schema["required"] as? [String] ?? [] {
            XCTAssertNotNil(object[key], "\(path).\(key) is required")
        }
        for (key, value) in object {
            guard let child = properties[key] as? [String: Any] else { continue }
            if let nested = value as? [String: Any] {
                try compare(nested, schema: child, root: root, at: "\(path).\(key)")
            } else if let list = value as? [[String: Any]], let items = resolve(child, root: root)["items"] as? [String: Any] {
                for entry in list { try compare(entry, schema: items, root: root, at: "\(path).\(key)[]") }
            }
        }
    }
}
