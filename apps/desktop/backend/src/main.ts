/** Sidecar entry: one JSON request per line on stdin, one JSON response per line on stdout.
 *  No network port is opened. */
import { createInterface } from 'node:readline';
import path from 'node:path';
import { createService } from './service';

const dataDir = process.env.BEEHIVE_DATA_DIR;
if (!dataDir) throw new Error('BEEHIVE_DATA_DIR is required');
const service = createService(dataDir, process.env.BEEHIVE_PROVIDERS_DIR ?? path.join(__dirname, 'providers'));

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async (line) => {
  let id: unknown = null;
  let secrets: string[] = [];
  try {
    const request = JSON.parse(line);
    id = request.id;
    secrets = [request.params?.password, request.params?.sshSecret].filter((s) => typeof s === 'string' && s);
    const result = await service.call(request.method, request.params);
    process.stdout.write(JSON.stringify({ id, result }) + '\n');
  } catch (e: any) {
    let message = String(e?.message ?? e);
    for (const s of secrets) message = message.replaceAll(s, '***');
    process.stdout.write(JSON.stringify({ id, error: { code: e?.code ?? 'INTERNAL', message } }) + '\n');
  }
});
input.on('close', async () => { await service.shutdown(); process.exit(0); });
