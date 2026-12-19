import { describe, expect, test } from 'bun:test'
import {
  createFrontendAssetsAPI,
  getFrontendAssetModuleUrl,
  getFrontendAssetUrl,
  getFrontendAssetVersion,
  normalizeFrontendAssetPath,
} from './frontend-assets'

describe('normalizeFrontendAssetPath', () => {
  test('normalizes leading dot segments and preserves nested paths', () => {
    expect(normalizeFrontendAssetPath('./chunks/body3d.js')).toBe('chunks/body3d.js')
    expect(normalizeFrontendAssetPath('././models/a.glb')).toBe('models/a.glb')
  })

  test('rejects empty, absolute, traversal, backslash, and hidden paths', () => {
    for (const value of [
      '',
      '/chunks/a.js',
      '../secret.js',
      'chunks/../../secret.js',
      'chunks/./a.js',
      'chunks//a.js',
      '.hidden.js',
      'chunks/.hidden/a.js',
      'chunks\\a.js',
      './',
    ]) {
      expect(() => normalizeFrontendAssetPath(value), value).toThrow('Invalid frontend asset path')
    }
  })
})

describe('getFrontendAssetUrl', () => {
  test('builds an authenticated, path-versioned same-origin URL', () => {
    expect(getFrontendAssetUrl('ext-id', 'chunks/body 3d.js', 'abc123')).toBe(
      '/api/v1/spindle/ext-id/frontend-assets-v/abc123/chunks/body%203d.js',
    )
    expect(getFrontendAssetUrl('ext-id', 'model.glb')).toBe(
      '/api/v1/spindle/ext-id/frontend-assets/model.glb',
    )
  })

  test('builds entry module URLs only when host metadata is present', () => {
    expect(getFrontendAssetModuleUrl('ext-id', 'frontend.js', 'abc123')).toBe(
      '/api/v1/spindle/ext-id/frontend-assets-v/abc123/frontend.js',
    )
    expect(getFrontendAssetModuleUrl('ext-id', undefined, 'abc123')).toBeNull()
    expect(getFrontendAssetModuleUrl('ext-id', 'frontend.js', undefined)).toBeNull()
    expect(getFrontendAssetModuleUrl('ext-id', '../escape.js', 'abc123')).toBeNull()
  })

  test('derives path versions from the host key or a sanitized manifest version fallback', () => {
    expect(getFrontendAssetVersion({ version: '1.0.0', frontend_assets_cache_key: 'abc123' })).toBe('abc123')
    expect(getFrontendAssetVersion({ version: '1.2.3/beta', frontend_assets_cache_key: undefined })).toBe('version-1.2.3_beta')
    expect(getFrontendAssetVersion({})).toBe('version-0')
  })
})

describe('createFrontendAssetsAPI', () => {
  test('exposes versioned URLs and imports modules with activity checks', async () => {
    const imported: string[] = []
    const activityChecks: string[] = []
    const api = createFrontendAssetsAPI({
      extensionId: 'ext-id',
      cacheKey: 'key-1',
      assertActive: () => { activityChecks.push('active') },
      importModule: async (url) => {
        imported.push(url)
        return { default: 42 }
      },
    })

    expect(api.url('./chunks/body.js')).toBe(
      '/api/v1/spindle/ext-id/frontend-assets-v/key-1/chunks/body.js',
    )
    await expect(api.loadModule<{ default: number }>('chunks/body.js')).resolves.toEqual({ default: 42 })
    expect(imported).toEqual(['/api/v1/spindle/ext-id/frontend-assets-v/key-1/chunks/body.js'])
    expect(activityChecks.length).toBe(3)
  })

  test('rejects loadModule when the extension becomes inactive during import', async () => {
    let active = true
    const api = createFrontendAssetsAPI({
      extensionId: 'ext-id',
      cacheKey: 'key-1',
      assertActive: () => {
        if (!active) throw new Error('SPINDLE_FRONTEND_INACTIVE')
      },
      importModule: async () => {
        active = false
        return {}
      },
    })
    await expect(api.loadModule('chunks/body.js')).rejects.toThrow('SPINDLE_FRONTEND_INACTIVE')
  })
})
