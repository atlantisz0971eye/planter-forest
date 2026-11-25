// Every message the forest sends, one JSON object per line, with `ms` since the recording started.
// A recording replays through the same protocol, so a renderer (the 2D page now, Unreal later) can play back
// a walk exactly as it happened and render it at any quality.
import fs from 'node:fs';
import path from 'node:path';

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export class Recorder {
  constructor(dir, header) {
    this.dir = dir; this.header = header; this.stream = null; this.t0 = 0; this.file = null;
  }

  // Opens lazily, so a server that nobody walked in leaves no empty files.
  write(msg) {
    if (this.done || !this.dir) return; // a finished walk stays finished; with no folder, nothing is kept
    if (!this.stream) {
      fs.mkdirSync(this.dir, { recursive: true });
      this.file = path.join(this.dir, `forest-${stamp()}.jsonl`);
      this.stream = fs.createWriteStream(this.file, { flags: 'a' });
      this.t0 = Date.now();
      for (const h of this.header()) this.stream.write(JSON.stringify({ ...h, ms: 0 }) + '\n');
    }
    this.stream.write(JSON.stringify({ ...msg, ms: Date.now() - this.t0 }) + '\n'); // the recording's clock always wins
  }

  // The secret law's changes go to a file of their own beside the recording (<name>.law.jsonl), never to clients.
  secret(msg) {
    if (this.done || !this.dir) return;
    if (!this.stream) this.write({ t: 'mark' }); // opens the recording, so both files share a name and a clock
    if (!this.secretStream) this.secretStream = fs.createWriteStream(this.file.replace(/\.jsonl$/, '.law.jsonl'), { flags: 'a' });
    this.secretStream.write(JSON.stringify({ ...msg, ms: Date.now() - this.t0 }) + '\n');
  }

  close() {
    if (this.stream) this.stream.end(); if (this.secretStream) this.secretStream.end();
    this.stream = null; this.secretStream = null; this.done = true;
  }
}

// Play a recording to one connection, in real time scaled by `speed`.
export async function replay(file, conn, speed = 1) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const start = Date.now();
  for (const line of lines) {
    if (!conn.open) return;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    const wait = msg.ms / speed - (Date.now() - start);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const { ms, ...rest } = msg;
    if (rest.t === 'meta' || rest.t === 'mark') continue;
    conn.send(JSON.stringify(rest));
  }
  if (conn.open) conn.send(JSON.stringify({ t: 'end' }));
}
