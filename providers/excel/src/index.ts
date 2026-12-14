import { BeehiveError, type Provider } from '../../../packages/database-core/src/index';
import { excelDocument } from '../../../packages/file-formats/src/excel-document';
import { openFile } from '../../sqlite/src/files';

export const provider: Provider = {
  async connect({ file }) {
    if (!file) throw new BeehiveError('INVALID_INPUT', 'Choose an Excel file');
    if (!file.toLowerCase().endsWith('.xlsx')) throw new BeehiveError('INVALID_FILE', 'Only .xlsx workbooks are supported');
    return openFile(file, 50 * 1024 * 1024, excelDocument);
  },
};
