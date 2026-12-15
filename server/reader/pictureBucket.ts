// Where the reader's story pictures live: the framework's public bucket, under
// one prefix. Shared by the picture writer and the daily clean-up so both name
// the same place; the clean-up only deletes keys under the prefix.
import type { StorageBucket } from 'ugly-app/server';

export const READER_PICTURE_BUCKET: StorageBucket = 'public';
export const READER_PICTURE_PREFIX = 'reader/img/';
