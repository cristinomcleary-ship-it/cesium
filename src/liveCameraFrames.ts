// The local relay sends one Content-Length-delimited JPEG per multipart section.
// Filling one bounded frame incrementally also handles boundaries split across TCP reads.
const maxHeaderBytes = 2048;
const maxFrameBytes = 4 * 1024 * 1024;

export function liveCameraBoundary(contentType: string | null): string {
  const match = /^multipart\/x-mixed-replace\s*;\s*boundary=(?:"([\w.-]{1,70})"|([\w.-]{1,70}))\s*$/i.exec(contentType ?? '');
  if (!match) throw new Error('现场视频响应格式异常。');
  return match[1] ?? match[2];
}

export class LiveCameraFrames {
  private readonly header = new Uint8Array(maxHeaderBytes);
  private headerLength = 0;
  private frame?: Uint8Array<ArrayBuffer>;
  private offset = 0;

  constructor(private readonly boundary: string) {}

  *push(bytes: Uint8Array): Generator<Uint8Array<ArrayBuffer>> {
    let index = 0;
    while (index < bytes.length) {
      if (this.frame) {
        const count = Math.min(bytes.length - index, this.frame.length - this.offset);
        this.frame.set(bytes.subarray(index, index + count), this.offset);
        index += count;
        this.offset += count;
        if (this.offset === this.frame.length) {
          const complete = this.frame;
          this.frame = undefined;
          this.offset = 0;
          yield complete;
        }
        continue;
      }
      if (this.headerLength === this.header.length) throw new Error('现场视频分帧头过长。');
      this.header[this.headerLength++] = bytes[index++];
      const n = this.headerLength;
      if (n < 4 || this.header[n - 1] !== 10 || this.header[n - 2] !== 13 || this.header[n - 3] !== 10 || this.header[n - 4] !== 13) continue;
      const header = new TextDecoder().decode(this.header.subarray(0, n)).trim();
      const [delimiter, ...fields] = header.split('\r\n');
      if (delimiter !== `--${this.boundary}` || !fields.some(f => /^content-type:\s*image\/jpeg$/i.test(f))) {
        throw new Error('现场视频分帧格式异常。');
      }
      const length = fields.find(f => /^content-length:/i.test(f))?.match(/^content-length:\s*(\d+)$/i)?.[1];
      const size = Number(length);
      if (!Number.isSafeInteger(size) || size < 1 || size > maxFrameBytes) throw new Error('现场视频帧长度异常。');
      this.frame = new Uint8Array(size);
      this.headerLength = 0;
    }
  }
}
