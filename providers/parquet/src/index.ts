import { basename, extname } from 'node:path';
import { BeehiveError, type Provider } from '../../../packages/database-core/src/index';
import { parquetDocument } from '../../../packages/file-formats/src/parquet-document';
import { openFile } from '../../sqlite/src/files';

export const provider: Provider = {
  async connect({ file }) {
    if (!file) throw new BeehiveError('INVALID_INPUT', 'Choose a Parquet file');
    return openFile(file, 200 * 1024 * 1024, (bytes) => parquetDocument(bytes, basename(file, extname(file))));
  },
};
