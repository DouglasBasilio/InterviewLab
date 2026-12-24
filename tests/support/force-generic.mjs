// Import this module FIRST in tests that load server modules without a dataset.
// A developer's local .env may point at a real private dataset; dotenv never overrides variables that are already set,
// so pinning them here guarantees the suite only ever sees the empty generic provider.
process.env.INTERVIEWLAB_DATA_MODE = 'generic';
process.env.INTERVIEWLAB_DATA_DIR = '';
process.env.STREAMING_CAPTIONS = '0';
