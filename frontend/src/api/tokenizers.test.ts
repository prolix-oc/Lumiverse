import { beforeEach, describe, expect, mock, test } from 'bun:test'

const post = mock((..._args: unknown[]) => Promise.resolve(undefined))

mock.module('./client', () => ({
  del: mock(),
  get: mock(),
  post,
  put: mock(),
}))

const { tokenizersApi } = await import('./tokenizers')

test('gives explicit tokenizer verification time for the complete resource download', async () => {
  post.mockClear()
  await tokenizersApi.test('gemma-3', 'hello')
  await tokenizersApi.resolve('unsloth/gemma-3-4b-it')

  expect(post).toHaveBeenNthCalledWith(
    1, '/tokenizers/test', { tokenizer_id: 'gemma-3', text: 'hello' }, { timeout: 130_000 },
  )
  expect(post).toHaveBeenNthCalledWith(
    2, '/tokenizers/resolve', { url: 'unsloth/gemma-3-4b-it' }, { timeout: 160_000 },
  )
})

describe('tokenizersApi.countForModel', () => {
  beforeEach(() => {
    post.mockClear()
  })

  test('forwards the exact signal and timeout options as the third post argument', async () => {
    const signal = new AbortController().signal
    const options = { signal, timeout: 12_345 }
    const response = { token_count: 17, char_count: 68 }
    post.mockResolvedValueOnce(response)

    await expect(tokenizersApi.countForModel('model-a', 'content', options)).resolves.toEqual(response)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith(
      '/tokenizers/count',
      { model_id: 'model-a', text: 'content' },
      options,
    )
  })

  test('preserves the response DTO and passes undefined options for two arguments', async () => {
    const response = { token_count: null, char_count: 7 }
    post.mockResolvedValueOnce(response)

    await expect(tokenizersApi.countForModel('model-b', 'example')).resolves.toEqual(response)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith(
      '/tokenizers/count',
      { model_id: 'model-b', text: 'example' },
      undefined,
    )
  })
})
