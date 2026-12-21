/**
 * How each provider hands its model to ONNX Runtime (T384).
 *
 * Safari 27.3 fails any whole read of an in-memory or Cache Storage blob
 * above 100 MiB. The tests model that limit on a small scale: a blob larger
 * than one 8 MiB slice cannot be read whole (arrayBuffer, stream) and
 * cannot be fetched through an object URL, only read in slices. Every
 * provider first loads the way it always did, and reads slices when that
 * fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ortMock = vi.hoisted(() => ({
  env: { wasm: {} as Record<string, unknown> },
  InferenceSession: { create: vi.fn() },
  Tensor: class {},
}));
vi.mock('onnxruntime-web/webgpu', () => ortMock);
vi.mock('onnxruntime-web/wasm', () => ortMock);

import { GlinerProvider, GLINER_MODEL_URL, GLINER_MODEL_SHA256, GLINER_TOKENIZER_FILES } from '../src/providers/gliner.ts';
import { GlinerBaseProvider, GLINER_BASE_MODEL_URL, GLINER_BASE_MODEL_SHA256, GLINER_BASE_TOKENIZER_FILES } from '../src/providers/gliner-base.ts';
import { BardsaiProvider, BARDSAI_MODEL_URL, BARDSAI_MODEL_SHA256, BARDSAI_TOKENIZER_FILES } from '../src/providers/bardsai.ts';
import { BardsaiV2Provider, BARDSAI_V2_VARIANTS } from '../src/providers/bardsai-v2.ts';
import { Gliner2Provider, GLINER2_VARIANTS, GLINER2_TOKENIZER_FILES } from '../src/providers/gliner2.ts';
import { OpenAiPrivacyFilterProvider, OPENAI_PF_VARIANTS, OPENAI_PF_TOKENIZER_FILES } from '../src/providers/openai-privacy-filter.ts';
import { createHash } from 'node:crypto';
import { fetchModelBlob, sessionFromModelBlob, verificationMarkerKey, verificationMarkerValue } from '../src/model-loader.ts';
import type { TokenizerFiles } from '../src/model-loader.ts';
import { memoryKV, memoryBlobCache } from '../src/env.ts';
import type { BlobCache, CoreEnv } from '../src/env.ts';

const SLICE = 8 * 1024 * 1024;
const SESSION = { inputNames: ['input_ids'], outputNames: ['logits'], release: vi.fn() };

/** A model larger than one slice, with marks at the start, across the slice boundary and at the end. */
function largeModel(seed: number): Uint8Array {
  const bytes = new Uint8Array(SLICE + 1000 + seed);
  bytes.set([seed, 1, 2, 3], 0);
  bytes.set([4, 5, 6, 7], SLICE - 2);
  bytes.set([8, 9, seed], bytes.length - 3);
  return bytes;
}

async function seedVerified(cache: BlobCache, url: string, sha256: string, blob: Blob): Promise<void> {
  await cache.put(url, blob);
  await cache.put(verificationMarkerKey(url, sha256), new Blob([verificationMarkerValue(sha256, blob.size)]));
}

async function seedTokenizer(cache: BlobCache, files: TokenizerFiles): Promise<void> {
  await seedVerified(cache, files[0].url, files[0].sha256, new Blob([JSON.stringify({ model: { type: 'Unigram' } })]));
  await seedVerified(cache, files[1].url, files[1].sha256, new Blob([JSON.stringify({ tokenizer_class: 'Fake' })]));
}

function makeEnv(modelCache: BlobCache): CoreEnv {
  return {
    kv: memoryKV(),
    modelCache,
    fetch: vi.fn(async () => { throw new TypeError('network disabled in tests'); }) as unknown as typeof fetch,
    wasm: { paths: '/base/' },
    assetBaseUrl: 'https://app.test/',
    // encode(): BardS.ai v2 asks the tokenizer for its single "▁" token while loading.
    buildTokenizer: vi.fn(() => ({ tokenize: () => [], encode: () => [6] })),
  };
}

function sameBytes(actual: unknown, expected: Uint8Array): boolean {
  return actual instanceof Uint8Array && Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength).equals(expected);
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let objectUrls: Map<string, Blob>;

beforeEach(() => {
  objectUrls = new Map();
  URL.createObjectURL = vi.fn((blob: Blob) => { const url = `blob:test-${objectUrls.size}`; objectUrls.set(url, blob); return url; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();

  // The limit, scaled down: nothing above one slice can be read whole.
  const arrayBuffer = Blob.prototype.arrayBuffer;
  vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
    if (this.size > SLICE) return Promise.reject(new DOMException('The I/O read operation failed.', 'NotReadableError'));
    return arrayBuffer.call(this);
  });
  const stream = Blob.prototype.stream;
  vi.spyOn(Blob.prototype, 'stream').mockImplementation(function (this: Blob) {
    if (this.size > SLICE) throw new DOMException('The I/O read operation failed.', 'NotReadableError');
    return stream.call(this);
  });
  // ONNX Runtime as far as loading goes: a URL is fetched whole, a Blob given as external data is read whole.
  ortMock.InferenceSession.create.mockImplementation(async (model: unknown, options?: { externalData?: Array<{ data: unknown }> }) => {
    if (typeof model === 'string') {
      const blob = objectUrls.get(model);
      if (!blob || blob.size > SLICE) throw new TypeError('Load failed');
    }
    for (const file of options?.externalData ?? []) {
      if (file.data instanceof Blob) await file.data.arrayBuffer();
    }
    return SESSION;
  });
});

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  vi.restoreAllMocks();
  ortMock.InferenceSession.create.mockReset();
});

describe('sessionFromModelBlob', () => {
  it('creates the session from an object URL when that works, and revokes the URL', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    const session = await sessionFromModelBlob(blob, ortMock.InferenceSession, { executionProviders: ['wasm'] });
    expect(session).toBe(SESSION);
    expect(ortMock.InferenceSession.create).toHaveBeenCalledTimes(1);
    expect(ortMock.InferenceSession.create).toHaveBeenCalledWith('blob:test-0', { executionProviders: ['wasm'] });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-0');
  });

  it('falls back to the bytes read in slices when the object URL does not load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = largeModel(1);
    const session = await sessionFromModelBlob(new Blob([model]), ortMock.InferenceSession, { executionProviders: ['wasm'] });
    expect(session).toBe(SESSION);
    expect(ortMock.InferenceSession.create).toHaveBeenCalledTimes(2);
    const [first, second] = ortMock.InferenceSession.create.mock.calls;
    expect(first[0]).toBe('blob:test-0');
    expect(sameBytes(second[0], model)).toBe(true);
    expect(second[1]).toEqual({ executionProviders: ['wasm'] });
    // The URL is gone before the second attempt starts.
    expect((URL.revokeObjectURL as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0])
      .toBeLessThan(ortMock.InferenceSession.create.mock.invocationCallOrder[1]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('throws the error of the second attempt when both fail', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ortMock.InferenceSession.create
      .mockReset()
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockRejectedValueOnce(new Error('protobuf parsing failed'));
    await expect(sessionFromModelBlob(new Blob([new Uint8Array(4)]), ortMock.InferenceSession, {}))
      .rejects.toThrow('protobuf parsing failed');
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
});

describe('providers load a model that cannot be read whole', () => {
  const single = [
    { name: 'GLiNER Small', make: (env: CoreEnv) => new GlinerProvider(env), url: GLINER_MODEL_URL, sha256: GLINER_MODEL_SHA256, tokenizer: GLINER_TOKENIZER_FILES, urlFirst: true },
    { name: 'GLiNER Base', make: (env: CoreEnv) => new GlinerBaseProvider(env), url: GLINER_BASE_MODEL_URL, sha256: GLINER_BASE_MODEL_SHA256, tokenizer: GLINER_BASE_TOKENIZER_FILES, urlFirst: true },
    { name: 'BardS.ai', make: (env: CoreEnv) => new BardsaiProvider(env), url: BARDSAI_MODEL_URL, sha256: BARDSAI_MODEL_SHA256, tokenizer: BARDSAI_TOKENIZER_FILES, urlFirst: true },
    { name: 'BardS.ai v2', make: (env: CoreEnv) => new BardsaiV2Provider(env, { variant: 'v2' }), url: BARDSAI_V2_VARIANTS.v2.model.url, sha256: BARDSAI_V2_VARIANTS.v2.model.sha256, tokenizer: BARDSAI_V2_VARIANTS.v2.tokenizer, urlFirst: false },
    { name: 'BardS.ai v3', make: (env: CoreEnv) => new BardsaiV2Provider(env, { variant: 'v3' }), url: BARDSAI_V2_VARIANTS.v3.model.url, sha256: BARDSAI_V2_VARIANTS.v3.model.sha256, tokenizer: BARDSAI_V2_VARIANTS.v3.tokenizer, urlFirst: false },
    { name: 'GLiNER2 yethdev', make: (env: CoreEnv) => new Gliner2Provider(env, { variant: 'yethdev' }), url: GLINER2_VARIANTS.yethdev.graph.url, sha256: GLINER2_VARIANTS.yethdev.graph.sha256, tokenizer: GLINER2_TOKENIZER_FILES, urlFirst: false },
  ];

  it('BardS.ai v2: a model that can be read whole is read whole', async () => {
    vi.restoreAllMocks(); // no limit: the whole read works
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const slice = vi.spyOn(Blob.prototype, 'slice');
    const bytes = largeModel(5);
    const cache = memoryBlobCache();
    const variant = BARDSAI_V2_VARIANTS.v2;
    await seedVerified(cache, variant.model.url, variant.model.sha256, new Blob([bytes]));
    await seedTokenizer(cache, variant.tokenizer);
    const provider = new BardsaiV2Provider(makeEnv(cache), { variant: 'v2' });
    slice.mockClear();

    await provider.load();

    expect(sameBytes(ortMock.InferenceSession.create.mock.calls[0][0], bytes)).toBe(true);
    expect(slice).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  for (const [index, model] of single.entries()) {
    it(`${model.name}: the session gets the model's bytes`, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});
      const bytes = largeModel(index);
      const cache = memoryBlobCache();
      await seedVerified(cache, model.url, model.sha256, new Blob([bytes]));
      await seedTokenizer(cache, model.tokenizer);
      const provider = model.make(makeEnv(cache));

      await provider.load();

      expect(provider.isLoaded()).toBe(true);
      const calls = ortMock.InferenceSession.create.mock.calls;
      expect(calls).toHaveLength(model.urlFirst ? 2 : 1);
      if (model.urlFirst) expect(typeof calls[0][0]).toBe('string');
      expect(sameBytes(calls[calls.length - 1][0], bytes)).toBe(true);
    });
  }

  it('GLiNER2 okasi: the external weights go in as bytes', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const variant = GLINER2_VARIANTS['okasi-q8'];
    const graph = new Uint8Array([7, 7, 7]);
    const weights = largeModel(9);
    const cache = memoryBlobCache();
    const env = makeEnv(cache);
    await seedVerified(cache, new URL(variant.graph.url, env.assetBaseUrl).href, variant.graph.sha256, new Blob([graph]));
    await seedVerified(cache, variant.data!.url, variant.data!.sha256, new Blob([weights]));
    await seedTokenizer(cache, GLINER2_TOKENIZER_FILES);
    const provider = new Gliner2Provider(env);

    await provider.load();

    expect(provider.isLoaded()).toBe(true);
    const [model, options] = ortMock.InferenceSession.create.mock.calls[0];
    expect(sameBytes(model, graph)).toBe(true);
    expect(options.externalData).toHaveLength(1);
    expect(options.externalData[0].path).toBe(variant.data!.dataPath);
    expect(sameBytes(options.externalData[0].data, weights)).toBe(true);
  });

  it('OpenAI Privacy Filter: the external weights go in as bytes', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const variant = OPENAI_PF_VARIANTS.q4;
    const graph = new Uint8Array([3, 3, 3]);
    const weights = largeModel(11);
    const cache = memoryBlobCache();
    await seedVerified(cache, variant.graph.url, variant.graph.sha256, new Blob([graph]));
    await seedVerified(cache, variant.data.url, variant.data.sha256, new Blob([weights]));
    await seedTokenizer(cache, OPENAI_PF_TOKENIZER_FILES);
    // The CPU provider: WebGPU is not there under Node, and the load path is the same.
    const provider = new OpenAiPrivacyFilterProvider(makeEnv(cache), { variant: 'q4', executionProvider: 'wasm' });

    await provider.load();

    expect(provider.isLoaded()).toBe(true);
    const [model, options] = ortMock.InferenceSession.create.mock.calls[0];
    expect(sameBytes(model, graph)).toBe(true);
    expect(options.externalData[0].path).toBe(variant.dataPath);
    expect(sameBytes(options.externalData[0].data, weights)).toBe(true);
  });
});

describe('the hash of a model', () => {
  const URL_ = 'https://example.com/resolve/abc/model.onnx';
  const loaderEnv = (cache: BlobCache) => ({
    cache,
    fetch: vi.fn(async () => { throw new TypeError('network disabled in tests'); }) as unknown as typeof fetch,
  });

  it('is computed from slices when the model cannot be read whole', async () => {
    const bytes = largeModel(3);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const cache = memoryBlobCache();
    await cache.put(URL_, new Blob([bytes])); // cached, no marker: hashed on this start
    const onVerified = vi.fn();

    const blob = await fetchModelBlob(loaderEnv(cache), URL_, undefined, { sha256, onVerified });

    expect(blob.size).toBe(bytes.length);
    expect(onVerified).toHaveBeenCalledWith({ url: URL_, sha256 });
    expect(await cache.match(verificationMarkerKey(URL_, sha256))).toBeDefined();
  });

  it('still rejects wrong bytes when it is computed from slices', async () => {
    const bytes = largeModel(3);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    bytes[SLICE + 7] ^= 1;
    const cache = memoryBlobCache();
    await cache.put(URL_, new Blob([bytes]));

    // The cached copy is evicted and the download is tried again (no network here).
    await expect(fetchModelBlob(loaderEnv(cache), URL_, undefined, { sha256, retryBaseDelayMs: 1 })).rejects.toThrow();
    expect(await cache.match(URL_)).toBeUndefined();
    expect(await cache.match(verificationMarkerKey(URL_, sha256))).toBeUndefined();
  });

  it('is computed from one whole read when that works', async () => {
    vi.restoreAllMocks(); // no limit
    const bytes = largeModel(3);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const cache = memoryBlobCache();
    await cache.put(URL_, new Blob([bytes]));
    const slice = vi.spyOn(Blob.prototype, 'slice');
    const whole = vi.spyOn(Blob.prototype, 'arrayBuffer');

    await fetchModelBlob(loaderEnv(cache), URL_, undefined, { sha256 });

    expect(slice).not.toHaveBeenCalled();
    expect(whole).toHaveBeenCalledTimes(1);
    expect(await cache.match(verificationMarkerKey(URL_, sha256))).toBeDefined();
  });
});
