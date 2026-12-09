import { configure } from '@testing-library/react';

// Pages are lazy-loaded; on a cold CI runner, or next to the API tests in a full `turbo` run, the
// first import of a page can take several seconds.
configure({ asyncUtilTimeout: 10_000 });
