import { emailSchema, personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SYSTEM_JOB, systemJobSchemas } from '@/jobs/queues';

export const echoSchemas = {
  body: z.strictObject({ name: personNameSchema, email: emailSchema }),
};

export const testJobSchemas = {
  body: systemJobSchemas[SYSTEM_JOB.test],
};
