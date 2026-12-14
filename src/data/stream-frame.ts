// n6k stream framing on a Unix socket: [u32 BE payload length][u8 type][payload], as kernel/src/wskernel/kernel.go.
export const JSONRPC_FRAME = 0x01;
export const N6K_FRAME = 0x02;
export const CLOSE_FRAME = 0x04;

const HEADER = 5;

export type StreamFrame = { type: number; payload: Buffer };

export function frame(type: number, payload: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(HEADER + payload.byteLength);
  out.writeUInt32BE(payload.byteLength, 0);
  out.writeUInt8(type, 4);
  out.set(payload, HEADER);
  return out;
}

export class FrameReader {
  private buffered = Buffer.alloc(0);

  push(chunk: Uint8Array): StreamFrame[] {
    this.buffered = Buffer.concat([this.buffered, chunk]);
    const frames: StreamFrame[] = [];
    while (this.buffered.length >= HEADER) {
      const end = HEADER + this.buffered.readUInt32BE(0);
      if (this.buffered.length < end) break;
      frames.push({
        type: this.buffered.readUInt8(4),
        payload: this.buffered.subarray(HEADER, end),
      });
      this.buffered = this.buffered.subarray(end);
    }
    return frames;
  }
}
