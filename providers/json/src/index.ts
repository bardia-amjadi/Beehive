import { basename, extname } from 'node:path';
import { BeehiveError, type Provider } from '../../../packages/database-core/src/index';
import { jsonDocument } from '../../../packages/file-formats/src/json-document';
import { openFile } from '../../sqlite/src/files';

export const provider: Provider = {
  async connect({ file }) {
    if (!file) throw new BeehiveError('INVALID_INPUT', 'Choose a JSON file');
    return openFile(file, 100 * 1024 * 1024, (bytes) => jsonDocument(bytes, basename(file, extname(file))));
  },
};
