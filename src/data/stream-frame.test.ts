import { expect, test } from "bun:test";
import { FrameReader, JSONRPC_FRAME, N6K_FRAME, frame } from "./stream-frame";

test("frames are a u32 BE length, a type byte and the payload", () => {
  expect([...frame(N6K_FRAME, Uint8Array.of(7, 8))]).toEqual([
    0, 0, 0, 2, 0x02, 7, 8,
  ]);
});

test("the reader yields whole frames across arbitrary chunk splits", () => {
  const wire = Buffer.concat([
    frame(N6K_FRAME, Uint8Array.of(1, 2, 3)),
    frame(JSONRPC_FRAME, Buffer.from("{}")),
    frame(N6K_FRAME, new Uint8Array()),
  ]);
  for (let split = 0; split <= wire.length; split++) {
    const reader = new FrameReader();
    const got = [
      ...reader.push(wire.subarray(0, split)),
      ...reader.push(wire.subarray(split)),
    ].map((f) => [f.type, [...f.payload]]);
    expect(got).toEqual([
      [N6K_FRAME, [1, 2, 3]],
      [JSONRPC_FRAME, [123, 125]],
      [N6K_FRAME, []],
    ]);
  }
});
