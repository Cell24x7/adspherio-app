import { UnrecoverableError, type Job } from 'bullmq';

import { logger } from '@/lib/logger';

import { pingHeartbeat } from '../heartbeat';
import { SYSTEM_JOB, systemJobSchemas } from '../queues';

/** Handles every job on the `system` queue, by job name. */
export async function processSystemJob(
  job: Job,
  heartbeat: () => Promise<unknown> = pingHeartbeat,
): Promise<{ ok: true }> {
  switch (job.name) {
    case SYSTEM_JOB.heartbeat: {
      systemJobSchemas[SYSTEM_JOB.heartbeat].parse(job.data);
      logger.info({ jobId: job.id }, 'heartbeat');
      await heartbeat(); // Better Stack heartbeat monitor (HEARTBEAT_URL)
      return { ok: true };
    }
    case SYSTEM_JOB.test: {
      const data = systemJobSchemas[SYSTEM_JOB.test].parse(job.data);
      logger.info(
        { jobId: job.id, payload: data, attempt: job.attemptsStarted },
        'system.test job',
      );
      if (data.fail) throw new Error('system.test was asked to fail (payload.fail = true)');
      return { ok: true };
    }
    case SYSTEM_JOB.sitesReverify: {
      systemJobSchemas[SYSTEM_JOB.sitesReverify].parse(job.data);
      const { reverifyAllSites } = await import('@/modules/sites/site.service');
      const result = await reverifyAllSites();
      logger.info({ jobId: job.id, ...result }, 'sites re-verified');
      // iOS apps' store listings (plan 15 P13); Google Play is never read on a schedule.
      const { recheckAppStores } = await import('@/modules/sites/app.service');
      const stores = await recheckAppStores();
      logger.info({ jobId: job.id, ...stores }, 'app store listings re-checked');
      return { ok: true };
    }
    case SYSTEM_JOB.campaignsTick: {
      systemJobSchemas[SYSTEM_JOB.campaignsTick].parse(job.data);
      const { campaignsTick } = await import('@/modules/campaigns/campaign.jobs');
      await campaignsTick();
      return { ok: true };
    }
    case SYSTEM_JOB.campaignsDailyReset: {
      systemJobSchemas[SYSTEM_JOB.campaignsDailyReset].parse(job.data);
      const { campaignsDailyReset } = await import('@/modules/campaigns/campaign.jobs');
      await campaignsDailyReset();
      return { ok: true };
    }
    case SYSTEM_JOB.geoipRefresh: {
      systemJobSchemas[SYSTEM_JOB.geoipRefresh].parse(job.data);
      const { downloadGeoipDatabase } = await import('@/modules/geo/geoip.download');
      await downloadGeoipDatabase();
      return { ok: true };
    }
    case SYSTEM_JOB.billingSpend: {
      systemJobSchemas[SYSTEM_JOB.billingSpend].parse(job.data);
      const { runSpendBatch } = await import('@/modules/events/spend.service');
      await runSpendBatch();
      return { ok: true };
    }
    case SYSTEM_JOB.fraudCtrAlerts: {
      systemJobSchemas[SYSTEM_JOB.fraudCtrAlerts].parse(job.data);
      const { checkCtrAnomalies } = await import('@/modules/fraud/fraud.service');
      const { checkIvtSpikes } = await import('@/modules/fraud/fraudOverview.service');
      await checkCtrAnomalies();
      await checkIvtSpikes();
      return { ok: true };
    }
    case SYSTEM_JOB.fraudUpdateRanges: {
      systemJobSchemas[SYSTEM_JOB.fraudUpdateRanges].parse(job.data);
      const { updateDatacenterRanges } = await import('@/modules/fraud/datacenter');
      await updateDatacenterRanges();
      return { ok: true };
    }
    case SYSTEM_JOB.statsRollup: {
      systemJobSchemas[SYSTEM_JOB.statsRollup].parse(job.data);
      const { runRollup } = await import('@/modules/stats/rollup.service');
      await runRollup();
      return { ok: true };
    }
    case SYSTEM_JOB.reconcileDaily: {
      systemJobSchemas[SYSTEM_JOB.reconcileDaily].parse(job.data);
      const { reconcileDay } = await import('@/modules/stats/reconcile.service');
      await reconcileDay();
      return { ok: true };
    }
    case SYSTEM_JOB.earningsFinalise: {
      systemJobSchemas[SYSTEM_JOB.earningsFinalise].parse(job.data);
      const { finaliseEarnings } = await import('@/modules/earnings/earnings.service');
      await finaliseEarnings();
      return { ok: true };
    }
    case SYSTEM_JOB.payoutsDay: {
      systemJobSchemas[SYSTEM_JOB.payoutsDay].parse(job.data);
      const { payoutDayJob } = await import('@/modules/payouts/payout.service');
      await payoutDayJob();
      return { ok: true };
    }
    case SYSTEM_JOB.reportsExport: {
      const data = systemJobSchemas[SYSTEM_JOB.reportsExport].parse(job.data);
      const { reportQuerySchema } = await import('@adspherio/shared');
      const { exportInBackground } = await import('@/modules/reports/export.service');
      const { notify } = await import('@/modules/notifications/notification.service');
      const query = reportQuerySchema.parse(data.query);
      const result = await exportInBackground(query, data.scope, data.format);
      await notify(data.scope.userId, 'reports.export_ready', {
        exportId: result.exportId,
        rows: result.rows,
      });
      return { ok: true };
    }
    case SYSTEM_JOB.reportsSchedules: {
      systemJobSchemas[SYSTEM_JOB.reportsSchedules].parse(job.data);
      const { queueDueSchedules } = await import('@/modules/reports/reportSchedules.service');
      const { getQueue, QUEUE } = await import('../queues');
      // One job per schedule and day (the job id), so a repeated run never sends twice.
      await queueDueSchedules(new Date(), (scheduleId, day) =>
        getQueue(QUEUE.system).add(
          SYSTEM_JOB.reportsScheduleSend,
          { scheduleId, day },
          { jobId: `report-schedule-${scheduleId}-${day}`, attempts: 1 },
        ),
      );
      return { ok: true };
    }
    case SYSTEM_JOB.reportsScheduleSend: {
      const data = systemJobSchemas[SYSTEM_JOB.reportsScheduleSend].parse(job.data);
      const { sendSchedule } = await import('@/modules/reports/reportSchedules.service');
      await sendSchedule(data.scheduleId);
      return { ok: true };
    }
    case SYSTEM_JOB.experimentsCheck: {
      systemJobSchemas[SYSTEM_JOB.experimentsCheck].parse(job.data);
      const { checkExperiments } = await import('@/modules/experiments/experiment.jobs');
      const counts = await checkExperiments();
      logger.info({ jobId: job.id, ...counts }, 'experiments checked');
      return { ok: true };
    }
    case SYSTEM_JOB.socialSync: {
      systemJobSchemas[SYSTEM_JOB.socialSync].parse(job.data);
      const { runSocialJob } = await import('@/modules/social/social.jobs');
      await runSocialJob('sync');
      return { ok: true };
    }
    case SYSTEM_JOB.socialSpend: {
      systemJobSchemas[SYSTEM_JOB.socialSpend].parse(job.data);
      const { runSocialJob } = await import('@/modules/social/social.jobs');
      await runSocialJob('spend');
      return { ok: true };
    }
    case SYSTEM_JOB.socialTokens: {
      systemJobSchemas[SYSTEM_JOB.socialTokens].parse(job.data);
      const { runSocialJob } = await import('@/modules/social/social.jobs');
      await runSocialJob('tokens');
      return { ok: true };
    }
    default:
      // Retrying cannot fix an unknown job name.
      throw new UnrecoverableError(`unknown system job "${job.name}"`);
  }
}
