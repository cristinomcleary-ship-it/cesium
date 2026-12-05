import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveCameraFrames, liveCameraBoundary } from './liveCameraFrames.ts';

const encode = (value: string) => new TextEncoder().encode(value);
const write = (value: string) => `--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: ${value.length}\r\n\r\n${value}\r\n`;

test('multipart camera boundary accepts the relay format and rejects unrelated content', () => {
  assert.equal(liveCameraBoundary('multipart/x-mixed-replace; boundary=ffmpeg'), 'ffmpeg');
  assert.equal(liveCameraBoundary('Multipart/x-mixed-replace; boundary="test-2"'), 'test-2');
  for (const invalid of [null, 'image/jpeg', 'text/html; boundary=ffmpeg', 'multipart/x-mixed-replace; boundary=']) {
    assert.throws(() => liveCameraBoundary(invalid));
  }
});

test('length-delimited JPEG payloads survive TCP chunk boundaries, binary CRLF, and adjacent frames', () => {
  const payloads = ['1', 'abc\r\n\r\n--ffmpeg', '3'];
  const data = encode(payloads.map(write).join(''));
  for (const step of [1, 2, 7, 15, data.length]) {
    const frames = new LiveCameraFrames('ffmpeg');
    const result: string[] = [];
    for (let i = 0; i < data.length; i += step) {
      for (const frame of frames.push(data.subarray(i, i + step))) result.push(new TextDecoder().decode(frame));
    }
    assert.deepEqual(result, payloads);
  }
});

test('invalid stream headers, excess lengths and truncation cannot produce false frames', () => {
  for (const invalid of ['--ffmpeg\r\ncontent-type: image/jpeg\r\ncontent-length: 0\r\n\r\n',
    write('a').replace('length: 1', 'length: 9999999999'), write('x').replace('image/jpeg', 'text/plain'),
    write('x').replace('--ffmpeg', '--other'), 'x'.repeat(2049)]) {
    assert.throws(() => [...new LiveCameraFrames('ffmpeg').push(encode(invalid))]);
  }
  assert.deepEqual([...new LiveCameraFrames('ffmpeg').push(encode(write('12345').slice(0, -4)))], []);
});
