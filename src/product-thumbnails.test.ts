import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { compressProductImage, downloadProductImage } from './product-thumbnails.ts';

test('旧 JPEG/PNG 和新下载的图片转换为有尺寸和字节上限的 WebP，重复运行不重新编码', async () => {
  const png = await sharp({ create: {
    width: 640, height: 480, channels: 3, background: '#4588ab',
  } }).png().toBuffer();
  const jpeg = await sharp(png).jpeg().toBuffer();
  const thumbnail = await compressProductImage('data:image/png;base64,' + png.toString('base64'));
  const fromDownload = await downloadProductImage('https://p16.ibyteimg.com/product', new AbortController().signal,
    async () => new Response(new Uint8Array(jpeg), { headers: { 'content-type': 'image/jpeg' } }));
  for(const value of [thumbnail,fromDownload]){
    assert.ok(value);
    assert.match(value, /^data:image\/webp;base64,/);
    const bytes = Buffer.from(value.slice(value.indexOf(',') + 1), 'base64');
    const info = await sharp(bytes).metadata();
    assert.deepEqual([info.format, info.width, info.height], ['webp', 240, 180]);
    assert.ok(bytes.length <= 20 * 1024);
    assert.equal(await compressProductImage(value), value);
  }
});

test('损坏文件、外部域名、超限和失败响应都不会作为已缓存图片', async () => {
  const allowed = 'https://p16.ibyteimg.com/product';
  const signal = new AbortController().signal;
  assert.equal(await compressProductImage('data:image/png;base64,YQ=='), null);
  assert.equal(await downloadProductImage('https://example.com/image', signal, async () => {
    assert.fail('不应连接非商品图片域名');
  }), null);
  assert.equal(await downloadProductImage(allowed, signal, async () => new Response(null,{status:503})), null);
  let canceled = false;
  const oversized = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
    cancel() { canceled = true; },
  });
  assert.equal(await downloadProductImage(allowed, signal,
    async () => new Response(oversized, { headers: { 'content-type': 'image/png' } })), null);
  assert.equal(canceled, true);
});
