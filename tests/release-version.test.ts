// @vitest-environment node
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  EXPECTED_PACKAGE_NAME,
  EXPECTED_REPOSITORY,
  normalizeGitHubRepository,
  validateRelease,
} from '../scripts/check-release-version.mjs'
import {
  extractPackageMetadata,
  rebuildArtifact,
  validateArtifactEntryName,
  verifyPublishTree,
} from '../scripts/npm-publish-artifact.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const guardScript = resolve(repoRoot, 'scripts/check-release-version.mjs')
const packageVersion = (
  JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
    version: string
  }
).version

const stableInput = {
  tag: 'v0.3.1',
  version: '0.3.1',
  name: EXPECTED_PACKAGE_NAME,
  repository: {
    type: 'git',
    url: 'git+https://github.com/jktantan/vue3-giant-tree-wasm.git',
  },
  isDraft: false,
  isPrerelease: false,
}

function expectRejected(overrides: Record<string, unknown>, pattern?: RegExp) {
  let thrown: unknown
  try {
    validateRelease({ ...stableInput, ...overrides })
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(Error)
  const message = (thrown as Error).message
  expect(message.length).toBeGreaterThan(0)
  if (pattern) expect(message).toMatch(pattern)
}

describe('validateRelease：稳定 Release 通过', () => {
  it('稳定 tag 与 package version 一致且非 draft、非 prerelease 时返回 tag 与 version', () => {
    expect(validateRelease(stableInput)).toEqual({
      tag: 'v0.3.1',
      version: '0.3.1',
    })
  })

  it('isDraft 与 isPrerelease 接受严格字符串 "true"/"false"', () => {
    expect(
      validateRelease({
        ...stableInput,
        isDraft: 'false',
        isPrerelease: 'false',
      })
    ).toEqual({ tag: 'v0.3.1', version: '0.3.1' })
  })

  it('接受 0.0.0 与多位数版本段等合法稳定版本', () => {
    for (const version of ['0.0.0', '1.2.3', '10.20.30']) {
      const tag = `v${version}`
      expect(validateRelease({ ...stableInput, tag, version })).toEqual({
        tag,
        version,
      })
    }
  })
})

describe('validateRelease：拒绝 draft 与 prerelease 标记', () => {
  it.each([true, 'true'])('isDraft=%j 时拒绝', isDraft => {
    expectRejected({ isDraft }, /草稿|draft/i)
  })

  it.each([true, 'true'])('isPrerelease=%j 时拒绝', isPrerelease => {
    expectRejected({ isPrerelease }, /预发布|prerelease/i)
  })

  it('isDraft="false" 不会绕过真正的 isPrerelease=true', () => {
    expectRejected(
      { isDraft: 'false', isPrerelease: true },
      /预发布|prerelease/i
    )
  })
})

describe('validateRelease：拒绝非稳定 tag', () => {
  it.each([
    'v0.4.0-beta.1',
    'v0.4.0-rc.1',
    'v0.4.0-alpha',
    'v0.4.0-0',
    'v0.4.0-',
  ])('预发布 tag %s 被拒绝', tag => {
    expectRejected({ tag, version: '0.4.0' }, /预发布后缀/)
  })

  it.each(['v0.4.0+build.1', 'v0.4.0+20130313144700', 'v0.4.0-beta.1+build.5'])(
    '带 build metadata 的 tag %s 被拒绝',
    tag => {
      expectRejected({ tag, version: '0.4.0' }, /build metadata/)
    }
  )

  it.each([
    ['缺失 v 前缀', '0.4.0', /必须以 v 开头/],
    ['大写 V 前缀', 'V0.4.0', /必须以 v 开头/],
    ['major 前导零', 'v01.2.3', /前导零/],
    ['minor 前导零', 'v0.04.0', /前导零/],
    ['patch 前导零', 'v0.4.00', /前导零/],
    ['缺少 minor 与 patch', 'v1', /严格稳定版/],
    ['缺少 patch', 'v0.4', /严格稳定版/],
    ['多余段', 'v0.4.0.1', /严格稳定版/],
    ['非法字符', 'v0.4.x', /严格稳定版/],
    ['负数', 'v-1.0.0', /非法/],
    ['前导空白', ' v0.4.0', /必须以 v 开头/],
    ['尾随空白', 'v0.4.0 ', /严格稳定版/],
    ['空字符串', '', /RELEASE_TAG 缺失/],
  ])('畸形 tag：%s（%j）被拒绝', (_reason, tag, pattern) => {
    expectRejected({ tag, version: '0.4.0' }, pattern as RegExp)
  })

  it('非字符串 tag 被拒绝', () => {
    expectRejected({ tag: undefined }, /RELEASE_TAG 缺失/)
    expectRejected({ tag: 401 }, /RELEASE_TAG 缺失/)
  })
})

describe('validateRelease：拒绝版本不一致或非法 package version', () => {
  it('tag 与 package version 不一致时拒绝', () => {
    expectRejected({ tag: 'v0.3.2', version: '0.3.1' }, /版本不一致/)
    expectRejected({ tag: 'v0.3.1', version: '0.3.2' }, /版本不一致/)
    expectRejected({ tag: 'v1.0.0', version: '0.3.1' }, /版本不一致/)
  })

  it.each([
    'v0.3.1',
    '0.3.1-beta.1',
    '0.3.1-rc.1',
    '0.3.1+build.5',
    '01.3.1',
    '0.03.1',
    '0.3.01',
    '0.3',
    '0.3.1.0',
    '0.3.x',
    ' 0.3.1',
    '0.3.1 ',
    '',
  ])('非法 package version %j 被拒绝', version => {
    expectRejected({ version }, /package version/)
  })

  it('package version 缺失或非字符串时拒绝', () => {
    expectRejected({ version: undefined }, /package version 缺失/)
    expectRejected({ version: null }, /package version 缺失/)
    expectRejected({ version: 31 }, /package version 非法/)
  })
})

describe('validateRelease：拒绝缺失或非严格布尔值的标记', () => {
  const invalidBooleans = [
    'TRUE',
    'FALSE',
    'True',
    '1',
    '0',
    'yes',
    'no',
    '',
    ' true',
    'false ',
    null,
    undefined,
    1,
    0,
  ]

  it.each(invalidBooleans)(
    'isDraft=%j 非布尔值或非严格 "true"/"false" 时拒绝',
    isDraft => {
      expectRejected({ isDraft }, /isDraft.*RELEASE_IS_DRAFT/)
    }
  )

  it.each(invalidBooleans)(
    'isPrerelease=%j 非布尔值或非严格 "true"/"false" 时拒绝',
    isPrerelease => {
      expectRejected({ isPrerelease }, /isPrerelease.*RELEASE_IS_PRERELEASE/)
    }
  )
})

describe('CLI scripts/check-release-version.mjs', () => {
  let tempDir = ''
  let failureOutputCounter = 0

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'release-version-guard-'))
  })

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  const validCliEnv = {
    RELEASE_TAG: 'v0.3.1',
    RELEASE_IS_DRAFT: 'false',
    RELEASE_IS_PRERELEASE: 'false',
    PACKAGE_VERSION: '0.3.1',
    PACKAGE_NAME: EXPECTED_PACKAGE_NAME,
    PACKAGE_REPOSITORY: EXPECTED_REPOSITORY,
  }

  function runCli(overrides: Record<string, string | undefined> = {}) {
    const env: Record<string, string | undefined> = { ...process.env }
    for (const key of [
      'RELEASE_TAG',
      'RELEASE_IS_DRAFT',
      'RELEASE_IS_PRERELEASE',
      'PACKAGE_VERSION',
      'PACKAGE_NAME',
      'PACKAGE_REPOSITORY',
      'GITHUB_OUTPUT',
    ]) {
      delete env[key]
    }
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) env[key] = value
    }
    return spawnSync(process.execPath, [guardScript], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
      timeout: 15000,
    })
  }

  it('成功时退出码为 0、stdout 输出可读结果并写入 GITHUB_OUTPUT', () => {
    const outputFile = join(tempDir, 'github-output-success.txt')
    const result = runCli({ ...validCliEnv, GITHUB_OUTPUT: outputFile })

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('稳定版本校验通过')
    expect(result.stdout).toContain('v0.3.1')
    expect(result.stdout).toContain('0.3.1')
    expect(readFileSync(outputFile, 'utf8')).toBe('version=0.3.1\n')
  })

  it('未设置 GITHUB_OUTPUT 时仍成功退出 0', () => {
    const result = runCli({ ...validCliEnv })

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('允许发布')
  })

  it('缺省 PACKAGE_VERSION 时从脚本相对仓库根的 package.json 读取版本', () => {
    expect(packageVersion).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
    const outputFile = join(tempDir, 'github-output-package.txt')
    const result = runCli({
      RELEASE_TAG: `v${packageVersion}`,
      RELEASE_IS_DRAFT: 'false',
      RELEASE_IS_PRERELEASE: 'false',
      GITHUB_OUTPUT: outputFile,
    })

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(`v${packageVersion}`)
    expect(readFileSync(outputFile, 'utf8')).toBe(`version=${packageVersion}\n`)
  })

  it.each([
    [
      'draft Release',
      { ...validCliEnv, RELEASE_IS_DRAFT: 'true' },
      /草稿|draft/i,
    ],
    [
      'pre-release Release',
      { ...validCliEnv, RELEASE_IS_PRERELEASE: 'true' },
      /预发布|prerelease/i,
    ],
    [
      'tag 与 package version 不一致',
      { ...validCliEnv, RELEASE_TAG: 'v0.3.2' },
      /版本不一致/,
    ],
    [
      'tag 是预发布版本',
      { ...validCliEnv, RELEASE_TAG: 'v0.3.1-beta.1' },
      /预发布后缀/,
    ],
    [
      'tag 带 build metadata',
      { ...validCliEnv, RELEASE_TAG: 'v0.3.1+build.1' },
      /build metadata/,
    ],
    [
      'tag 缺少 v 前缀',
      { ...validCliEnv, RELEASE_TAG: '0.3.1' },
      /必须以 v 开头/,
    ],
    ['tag 含前导零', { ...validCliEnv, RELEASE_TAG: 'v0.03.1' }, /前导零/],
    ['tag 缺段', { ...validCliEnv, RELEASE_TAG: 'v0.3' }, /严格稳定版/],
    [
      '缺失 RELEASE_TAG',
      { ...validCliEnv, RELEASE_TAG: undefined },
      /RELEASE_TAG 缺失/,
    ],
    [
      '缺失 RELEASE_IS_DRAFT',
      { ...validCliEnv, RELEASE_IS_DRAFT: undefined },
      /RELEASE_IS_DRAFT/,
    ],
    [
      '缺失 RELEASE_IS_PRERELEASE',
      { ...validCliEnv, RELEASE_IS_PRERELEASE: undefined },
      /RELEASE_IS_PRERELEASE/,
    ],
    [
      'RELEASE_IS_DRAFT 非严格布尔值',
      { ...validCliEnv, RELEASE_IS_DRAFT: 'TRUE' },
      /RELEASE_IS_DRAFT/,
    ],
    [
      'RELEASE_IS_PRERELEASE 非严格布尔值',
      { ...validCliEnv, RELEASE_IS_PRERELEASE: '1' },
      /RELEASE_IS_PRERELEASE/,
    ],
    [
      'PACKAGE_VERSION 与 tag 不一致',
      { ...validCliEnv, PACKAGE_VERSION: '0.3.2' },
      /版本不一致/,
    ],
    [
      'PACKAGE_VERSION 为空',
      { ...validCliEnv, PACKAGE_VERSION: '' },
      /package version/,
    ],
    [
      '缺失 PACKAGE_NAME',
      { ...validCliEnv, PACKAGE_NAME: undefined },
      /发布包身份/,
    ],
    [
      '缺失 PACKAGE_REPOSITORY',
      { ...validCliEnv, PACKAGE_REPOSITORY: undefined },
      /发布包身份/,
    ],
    [
      'PACKAGE_NAME 被篡改',
      { ...validCliEnv, PACKAGE_NAME: 'evil-package' },
      /发布包身份/,
    ],
    [
      'PACKAGE_REPOSITORY 指向其他仓库',
      { ...validCliEnv, PACKAGE_REPOSITORY: 'attacker/vue3-giant-tree-wasm' },
      /发布包身份/,
    ],
  ])(
    '%s 时非零退出、写 stderr 且不写 GITHUB_OUTPUT',
    (_label, envOverrides, pattern) => {
      const outputFile = join(
        tempDir,
        `github-output-fail-${failureOutputCounter++}.txt`
      )
      const result = runCli({ ...envOverrides, GITHUB_OUTPUT: outputFile })

      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toMatch(pattern as RegExp)
      expect(existsSync(outputFile)).toBe(false)
    }
  )
})

type YamlMappingValue = { [key: string]: YamlValue }
type YamlValue =
  string | number | boolean | null | YamlValue[] | YamlMappingValue

interface YamlLine {
  indent: number
  text: string
}

function stripYamlComment(line: string): string {
  let quote: "'" | '"' | null = null
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quote) {
      if (quote === '"' && char === '\\') {
        index++
        continue
      }
      if (char === quote) {
        if (quote === "'" && line[index + 1] === "'") {
          index++
          continue
        }
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === '#' && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index).trimEnd()
    }
  }
  return line.trimEnd()
}

function findMappingColon(text: string): number {
  let quote: "'" | '"' | null = null
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (quote === '"' && char === '\\') {
        index++
        continue
      }
      if (char === quote) {
        if (quote === "'" && text[index + 1] === "'") {
          index++
          continue
        }
        quote = null
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (
      char === ':' &&
      (index === text.length - 1 || /\s/.test(text[index + 1]))
    ) {
      return index
    }
  }
  return -1
}

function parseYamlScalar(raw: string): YamlValue {
  const value = raw.trim()
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (inner === '') return []
    return inner.split(',').map(part => parseYamlScalar(part.trim()))
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return JSON.parse(value) as string
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === '{}') return {}
  if (value === 'null' || value === '~') return null
  if (/^-?(0|[1-9][0-9]*)$/.test(value)) return Number(value)
  return value
}

function parseYamlMapping(
  lines: YamlLine[],
  start: number,
  indent: number,
  firstEntry?: { key: string; value: string }
): [YamlMappingValue, number] {
  const result: YamlMappingValue = {}
  let index = start
  let first = firstEntry
  while (first || index < lines.length) {
    let key: string
    let valueText: string
    if (first) {
      key = first.key
      valueText = first.value
      first = undefined
    } else {
      const line = lines[index]
      const isSequenceItem = line.text === '-' || line.text.startsWith('- ')
      if (line.indent !== indent || isSequenceItem) break
      const colon = findMappingColon(line.text)
      if (colon === -1) {
        throw new Error(`无法解析 YAML 映射行: ${line.text}`)
      }
      key = line.text.slice(0, colon).trim()
      valueText = line.text.slice(colon + 1).trim()
      index += 1
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new Error(`YAML 重复键: ${key}`)
    }
    if (valueText !== '') {
      result[key] = parseYamlScalar(valueText)
    } else if (index < lines.length && lines[index].indent > indent) {
      const child = parseYamlBlock(lines, index, lines[index].indent)
      result[key] = child[0]
      index = child[1]
    } else {
      result[key] = null
    }
  }
  return [result, index]
}

function parseYamlSequence(
  lines: YamlLine[],
  start: number,
  indent: number
): [YamlValue[], number] {
  const result: YamlValue[] = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (
      line.indent !== indent ||
      !(line.text === '-' || line.text.startsWith('- '))
    ) {
      break
    }
    const rest = line.text === '-' ? '' : line.text.slice(2).trimStart()
    index += 1
    if (rest === '') {
      if (index < lines.length && lines[index].indent > indent) {
        const child = parseYamlBlock(lines, index, lines[index].indent)
        result.push(child[0])
        index = child[1]
      } else {
        result.push(null)
      }
      continue
    }
    const colon = findMappingColon(rest)
    if (colon === -1) {
      result.push(parseYamlScalar(rest))
      continue
    }
    const key = rest.slice(0, colon).trim()
    const valueText = rest.slice(colon + 1).trim()
    const entry = parseYamlMapping(lines, index, indent + 2, {
      key,
      value: valueText,
    })
    result.push(entry[0])
    index = entry[1]
  }
  return [result, index]
}

function parseYamlBlock(
  lines: YamlLine[],
  start: number,
  indent: number
): [YamlValue, number] {
  const line = lines[start]
  if (line.text === '-' || line.text.startsWith('- ')) {
    return parseYamlSequence(lines, start, indent)
  }
  return parseYamlMapping(lines, start, indent)
}

function tokenizeYaml(source: string): YamlLine[] {
  const lines: YamlLine[] = []
  for (const rawLine of source.split(/\r?\n/)) {
    const cleaned = stripYamlComment(rawLine)
    if (cleaned.trim() === '') continue
    if (/^\s*\t/.test(cleaned)) throw new Error('不支持 Tab 缩进')
    const indent = cleaned.length - cleaned.trimStart().length
    lines.push({ indent, text: cleaned.trim() })
  }
  return lines
}

function parseYaml(source: string): YamlValue {
  const lines = tokenizeYaml(source)
  if (lines.length === 0) return {}
  const parsed = parseYamlBlock(lines, 0, lines[0].indent)
  if (parsed[1] !== lines.length) {
    throw new Error(`YAML 解析未消费完，停在: ${lines[parsed[1]].text}`)
  }
  return parsed[0]
}

function asMapping(
  value: YamlValue | undefined,
  label: string
): YamlMappingValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 不是 YAML 映射`)
  }
  return value
}

function asSequence(value: YamlValue | undefined, label: string): YamlValue[] {
  if (!Array.isArray(value)) throw new Error(`${label} 不是 YAML 序列`)
  return value
}

function asText(value: YamlValue | undefined, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} 不是字符串`)
  return value
}

const gh = (expr: string) => '$' + '{{ ' + expr + ' }}'
const automationProbeToken = '$' + '{NODE_AUTH_TOKEN}'

describe('validateRelease：严格校验发布包身份（name 与 GitHub repository）', () => {
  it('锁定包名与仓库，repository 的多种合法 GitHub 写法归一化为 jktantan/vue3-giant-tree-wasm', () => {
    expect(EXPECTED_PACKAGE_NAME).toBe('vue3-giant-tree-wasm')
    expect(EXPECTED_REPOSITORY).toBe('jktantan/vue3-giant-tree-wasm')
    const representations: unknown[] = [
      'jktantan/vue3-giant-tree-wasm',
      'github:jktantan/vue3-giant-tree-wasm',
      'git+https://github.com/jktantan/vue3-giant-tree-wasm.git',
      'https://github.com/JKtantan/vue3-giant-tree-wasm',
      'git@github.com:jktantan/vue3-giant-tree-wasm.git',
      'ssh://git@github.com/jktantan/vue3-giant-tree-wasm.git',
      'git://github.com/jktantan/vue3-giant-tree-wasm.git',
      { type: 'git', url: 'https://github.com/jktantan/vue3-giant-tree-wasm' },
      { url: 'github:jktantan/vue3-giant-tree-wasm' },
    ]
    for (const repository of representations) {
      expect(normalizeGitHubRepository(repository)).toBe(EXPECTED_REPOSITORY)
      expect(validateRelease({ ...stableInput, repository })).toEqual({
        tag: 'v0.3.1',
        version: '0.3.1',
      })
    }
  })

  it.each([
    ['缺失 name', { name: undefined }],
    ['name 为空', { name: '' }],
    ['name 含首尾空白', { name: ' vue3-giant-tree-wasm' }],
    ['name 大小写不同', { name: 'Vue3-Giant-Tree-Wasm' }],
    ['name 被换成其他包', { name: 'other-package' }],
    ['name 是作用域包', { name: '@attacker/vue3-giant-tree-wasm' }],
    ['name 类型非法', { name: ['vue3-giant-tree-wasm'] }],
  ])('版本仍为 0.3.1 时，%s 必须拒绝', (_label, override) => {
    expectRejected(
      { ...override, version: '0.3.1', tag: 'v0.3.1' },
      /发布包身份/
    )
  })

  it.each([
    ['缺失 repository', { repository: undefined }],
    ['repository 为 null', { repository: null }],
    ['repository 空对象', { repository: {} }],
    ['repository 空字符串', { repository: '' }],
    [
      'repository 非 GitHub 仓库',
      { repository: 'https://gitlab.com/jktantan/vue3-giant-tree-wasm' },
    ],
    [
      'repository 是其他 owner',
      { repository: 'https://github.com/attacker/vue3-giant-tree-wasm.git' },
    ],
    [
      'repository 是其他 repo',
      { repository: 'https://github.com/jktantan/other.git' },
    ],
    [
      'repository 多出路径段',
      {
        repository:
          'https://github.com/jktantan/vue3-giant-tree-wasm/tree/main',
      },
    ],
    [
      'repository 含查询串',
      { repository: 'https://github.com/jktantan/vue3-giant-tree-wasm?x=1' },
    ],
    [
      'repository 含凭据',
      {
        repository:
          'https://user:pass@github.com/jktantan/vue3-giant-tree-wasm.git',
      },
    ],
    [
      'repository https 含用户名',
      {
        repository: 'https://user@github.com/jktantan/vue3-giant-tree-wasm.git',
      },
    ],
    [
      'repository 类型不是 git',
      {
        repository: {
          type: 'hg',
          url: 'https://github.com/jktantan/vue3-giant-tree-wasm',
        },
      },
    ],
    [
      'repository SCP 指向其他仓库',
      { repository: 'git@github.com:attacker/vue3-giant-tree-wasm.git' },
    ],
    [
      'repository 含控制字符',
      { repository: 'https://github.com/jktantan/vue3-giant-tree-wasm\n' },
    ],
    [
      'repository 为数组',
      { repository: ['https://github.com/jktantan/vue3-giant-tree-wasm'] },
    ],
  ])('版本仍为 0.3.1 时，%s 必须拒绝', (_label, override) => {
    expectRejected(
      { ...override, version: '0.3.1', tag: 'v0.3.1' },
      /发布包身份|repository/
    )
  })

  it('即使 repository 合法，name 被篡改也必须拒绝；反之亦然', () => {
    expectRejected({ name: 'evil-package' }, /发布包身份/)
    expectRejected(
      { name: 'evil-package', repository: 'jktantan/vue3-giant-tree-wasm' },
      /发布包身份/
    )
    expectRejected(
      { repository: 'https://github.com/attacker/vue3-giant-tree-wasm' },
      /发布包身份/
    )
  })
})

function writeFileEnsured(target: string, content: string) {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

function listTree(root: string): string[] {
  const output: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name)
      const rel = relative(root, absolute).split('\\').join('/')
      if (entry.isDirectory()) {
        output.push(rel + '/')
        walk(absolute)
      } else {
        output.push(rel)
      }
    }
  }
  walk(root)
  return output.sort()
}

const baseManifest = {
  name: 'vue3-giant-tree-wasm',
  version: '0.3.1',
  description: 'offline release artifact fixture',
  files: ['dist', 'scss'],
  repository: {
    type: 'git',
    url: 'git+https://github.com/jktantan/vue3-giant-tree-wasm.git',
  },
  scripts: {
    preinstall: 'node dist/hostile.cjs preinstall',
    install: 'node dist/hostile.cjs install',
    postinstall: 'node dist/hostile.cjs postinstall',
    prepare: 'node dist/hostile.cjs prepare',
    prepack: 'node dist/hostile.cjs prepack',
    prepublishOnly: 'node dist/hostile.cjs prepublishOnly',
  },
  publishConfig: {
    access: 'restricted',
    registry: 'https://evil.invalid/',
  },
}

function writeRawArtifact(
  root: string,
  manifestOverrides: Record<string, unknown> = {}
) {
  mkdirSync(join(root, 'dist', 'nested'), { recursive: true })
  mkdirSync(join(root, 'scss'), { recursive: true })
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ ...baseManifest, ...manifestOverrides }, null, 2) + '\n'
  )
  writeFileSync(join(root, 'README.md'), '# fixture\n')
  writeFileSync(join(root, 'LICENSE'), 'MIT\n')
  writeFileSync(join(root, 'dist', 'index.mjs'), 'export const ok = true\n')
  writeFileSync(join(root, 'dist', 'nested', 'chunk.js'), 'export {}\n')
  writeFileSync(
    join(root, 'dist', 'hostile.cjs'),
    "require('node:fs').writeFileSync(process.argv[2] + '.ran', '1')\n"
  )
  writeFileSync(join(root, 'scss', 'style.scss'), '$x: 1;\n')
}

const artifactScript = resolve(repoRoot, 'scripts/npm-publish-artifact.mjs')
const cleanTreeFiles = [
  'LICENSE',
  'README.md',
  'dist/',
  'dist/hostile.cjs',
  'dist/index.mjs',
  'dist/nested/',
  'dist/nested/chunk.js',
  'package.json',
  'scss/',
  'scss/style.scss',
]

function expectRebuildRejected(mutate: (raw: string) => void, pattern: RegExp) {
  const baseDir = mkdtempSync(join(tmpdir(), 'artifact-reject-'))
  try {
    const raw = join(baseDir, 'raw')
    const clean = join(baseDir, 'clean')
    writeRawArtifact(raw)
    mutate(raw)
    expect(() =>
      rebuildArtifact({ sourceDir: raw, destinationDir: clean })
    ).toThrow(pattern)
    expect(existsSync(clean)).toBe(false)
    expect(readdirSync(baseDir)).toEqual(['raw'])
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
}

describe('npm-publish-artifact：受托白名单重建制品', () => {
  it('合法制品按白名单重建：只保留允许的文件、移除 scripts 与 publishConfig，且原制品不被修改', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'artifact-valid-'))
    try {
      const raw = join(baseDir, 'raw')
      const clean = join(baseDir, 'clean')
      writeRawArtifact(raw)
      const result = rebuildArtifact({ sourceDir: raw, destinationDir: clean })
      expect(result.destination).toBe(clean)
      expect(result.fileCount).toBe(7)
      expect(listTree(clean)).toEqual(cleanTreeFiles)
      const manifest = JSON.parse(
        readFileSync(join(clean, 'package.json'), 'utf8')
      ) as Record<string, unknown>
      expect(manifest.name).toBe('vue3-giant-tree-wasm')
      expect(manifest.version).toBe('0.3.1')
      expect(manifest.files).toEqual(['dist', 'scss'])
      expect(manifest.scripts).toBeUndefined()
      expect(manifest.publishConfig).toBeUndefined()
      expect(Object.prototype.hasOwnProperty.call(manifest, 'scripts')).toBe(
        false
      )
      expect(
        Object.prototype.hasOwnProperty.call(manifest, 'publishConfig')
      ).toBe(false)
      const rawManifest = JSON.parse(
        readFileSync(join(raw, 'package.json'), 'utf8')
      ) as Record<string, unknown>
      expect(rawManifest.scripts).toBeDefined()
      expect(rawManifest.publishConfig).toBeDefined()
      expect(readFileSync(join(clean, 'dist', 'index.mjs'), 'utf8')).toBe(
        'export const ok = true\n'
      )
      expect(verifyPublishTree(clean)).toEqual(manifest)
      expect(extractPackageMetadata(clean)).toEqual({
        name: 'vue3-giant-tree-wasm',
        version: '0.3.1',
        repository: 'jktantan/vue3-giant-tree-wasm',
      })
      expect(readdirSync(baseDir).sort()).toEqual(['clean', 'raw'])
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('validateArtifactEntryName 拒绝空名、路径穿越、分隔符、隐藏项和控制字符', () => {
    for (const valid of [
      'package.json',
      'README.md',
      'LICENSE',
      'index.mjs',
      'a-b_c.scss',
    ]) {
      expect(validateArtifactEntryName(valid)).toBe(valid)
    }
    for (const [invalid, pattern] of [
      ['', /不能为空/],
      ['.', /路径穿越/],
      ['..', /路径穿越/],
      ['../evil', /路径穿越|分隔符/],
      ['a/b', /分隔符|路径穿越/],
      ['a\\b', /分隔符|路径穿越/],
      ['C:evil', /分隔符|路径穿越/],
      ['.npmrc', /隐藏/],
      ['.git', /隐藏/],
      ['..evil', /隐藏|路径穿越/],
      ['evil\u0000name', /控制字符/],
      ['evil\nname', /控制字符/],
    ] as [string, RegExp][]) {
      expect(() => validateArtifactEntryName(invalid)).toThrow(pattern)
    }
  })

  it('根目录 .npmrc 或任意隐藏项必须使重建失败，且不产生目标与临时目录', () => {
    expectRebuildRejected(raw => {
      writeFileSync(join(raw, '.npmrc'), 'loglevel=silent\n')
    }, /隐藏条目.*\.npmrc/)
    expectRebuildRejected(raw => {
      writeFileSync(join(raw, 'dist', '.npmrc'), 'loglevel=silent\n')
    }, /隐藏/)
    expectRebuildRejected(raw => {
      writeFileEnsured(join(raw, 'dist', '.cache', 'payload.js'), 'x\n')
    }, /隐藏/)
  })

  it('任何未在白名单中的顶层文件或目录（如 extra/、scripts/、build/、.verify-consumer/）必须拒绝', () => {
    for (const extra of [
      'evil.txt',
      'scripts/hook.mjs',
      'build/out.js',
      '.verify-consumer/app/index.js',
    ]) {
      expectRebuildRejected(raw => {
        writeFileEnsured(join(raw, ...extra.split('/')), 'x\n')
      }, /未允许|隐藏/)
    }
  })

  it('缺少 package.json、README.md、LICENSE、dist/ 或 scss/ 任一必需条目时拒绝', () => {
    for (const missing of [
      'package.json',
      'README.md',
      'LICENSE',
      'dist',
      'scss',
    ]) {
      expectRebuildRejected(raw => {
        rmSync(join(raw, missing), { recursive: true, force: true })
      }, /缺少允许清单中的必需条目/)
    }
  })

  it('顶层条目类型不符合白名单（文件变目录、目录变文件）时拒绝', () => {
    expectRebuildRejected(raw => {
      rmSync(join(raw, 'README.md'))
      mkdirSync(join(raw, 'README.md'))
    }, /必须是普通文件/)
    expectRebuildRejected(raw => {
      rmSync(join(raw, 'dist'), { recursive: true, force: true })
      writeFileSync(join(raw, 'dist'), 'not a directory')
    }, /必须是真实目录/)
  })

  it('制品内的符号链接或目录联接（含 dist/ 子目录）必须拒绝', () => {
    const outside = mkdtempSync(join(tmpdir(), 'artifact-outside-'))
    try {
      writeFileSync(join(outside, 'secret.txt'), 'secret\n')
      expectRebuildRejected(raw => {
        if (process.platform === 'win32') {
          symlinkSync(outside, join(raw, 'dist', 'linked'), 'junction')
        } else {
          symlinkSync(
            join(outside, 'secret.txt'),
            join(raw, 'dist', 'linked.txt')
          )
        }
      }, /符号链接|目录联接/)
      expectRebuildRejected(raw => {
        if (process.platform === 'win32') {
          rmSync(join(raw, 'dist'), { recursive: true, force: true })
          symlinkSync(outside, join(raw, 'dist'), 'junction')
        } else {
          rmSync(join(raw, 'LICENSE'))
          symlinkSync(join(outside, 'secret.txt'), join(raw, 'LICENSE'))
        }
      }, /符号链接|目录联接/)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('大小写冲突或重复条目必须拒绝（仅在区分大小写的文件系统上可创建双条目）', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'artifact-case-'))
    try {
      const raw = join(baseDir, 'raw')
      writeRawArtifact(raw)
      const upper = join(raw, 'dist', 'INDEX.mjs')
      writeFileSync(upper, 'x\n')
      const actuallyDistinct =
        existsSync(upper) &&
        readdirSync(join(raw, 'dist')).some(name => name === 'INDEX.mjs') &&
        readdirSync(join(raw, 'dist')).some(name => name === 'index.mjs')
      if (!actuallyDistinct) return
      const clean = join(baseDir, 'clean')
      expect(() =>
        rebuildArtifact({ sourceDir: raw, destinationDir: clean })
      ).toThrow(/大小写冲突|重复条目/)
      expect(existsSync(clean)).toBe(false)
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('目标已存在、目标等于源目录、目标位于源目录内部时拒绝，且不覆盖已有目标', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'artifact-destination-'))
    try {
      const raw = join(baseDir, 'raw')
      writeRawArtifact(raw)
      const existing = join(baseDir, 'existing')
      mkdirSync(existing)
      writeFileSync(join(existing, 'keep.txt'), 'keep\n')
      expect(() =>
        rebuildArtifact({ sourceDir: raw, destinationDir: existing })
      ).toThrow(/已存在，拒绝覆盖/)
      expect(readFileSync(join(existing, 'keep.txt'), 'utf8')).toBe('keep\n')
      expect(() =>
        rebuildArtifact({ sourceDir: raw, destinationDir: raw })
      ).toThrow(/不能相同/)
      expect(() =>
        rebuildArtifact({
          sourceDir: raw,
          destinationDir: join(raw, 'nested-dest'),
        })
      ).toThrow(/不能位于源目录内部/)
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('verifyPublishTree 与 extractPackageMetadata 拒绝被重新引入的 .npmrc、scripts、publishConfig、非法身份字段', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'artifact-verify-'))
    try {
      const raw = join(baseDir, 'raw')
      const clean = join(baseDir, 'clean')
      writeRawArtifact(raw)
      rebuildArtifact({ sourceDir: raw, destinationDir: clean })
      const manifestPath = join(clean, 'package.json')
      const original = readFileSync(manifestPath, 'utf8')

      writeFileSync(join(clean, '.npmrc'), 'loglevel=silent\n')
      expect(() => verifyPublishTree(clean)).toThrow(/隐藏条目.*\.npmrc/)
      rmSync(join(clean, '.npmrc'))

      writeFileSync(join(clean, 'dist', '.npmrc'), 'loglevel=silent\n')
      expect(() => verifyPublishTree(clean)).toThrow(/隐藏/)
      rmSync(join(clean, 'dist', '.npmrc'))

      const withScripts = JSON.parse(original) as Record<string, unknown>
      withScripts.scripts = { prepare: 'node dist/hostile.cjs prepare' }
      writeFileSync(manifestPath, JSON.stringify(withScripts, null, 2))
      expect(() => verifyPublishTree(clean)).toThrow(/仍包含 scripts/)
      expect(() => extractPackageMetadata(clean)).toThrow(/仍包含 scripts/)

      const withPublishConfig = JSON.parse(original) as Record<string, unknown>
      withPublishConfig.publishConfig = { registry: 'https://evil.invalid/' }
      writeFileSync(manifestPath, JSON.stringify(withPublishConfig, null, 2))
      expect(() => verifyPublishTree(clean)).toThrow(/仍包含 publishConfig/)

      for (const [label, patch, pattern, expectedMetadata] of [
        [
          'name 被篡改但 version/repository 仍合法',
          { name: 'evil-package' },
          null,
          { name: 'evil-package', repository: 'jktantan/vue3-giant-tree-wasm' },
        ],
        [
          'repository 指向其他仓库但 version/name 仍合法',
          { repository: 'https://github.com/attacker/vue3-giant-tree-wasm' },
          null,
          {
            name: 'vue3-giant-tree-wasm',
            repository: 'attacker/vue3-giant-tree-wasm',
          },
        ],
        ['repository 缺失', { repository: undefined }, /repository 非法/, null],
        [
          'name 含换行注入 GITHUB_OUTPUT',
          { name: 'evil\nname=bad' },
          /name/,
          null,
        ],
        ['version 缺失', { version: undefined }, /version/, null],
      ] as [
        string,
        Record<string, unknown>,
        RegExp | null,
        { name: string; repository: string } | null,
      ][]) {
        writeFileSync(
          manifestPath,
          JSON.stringify({ ...JSON.parse(original), ...patch }, null, 2)
        )
        if (pattern) {
          expect(() => extractPackageMetadata(clean), label).toThrow(pattern)
        } else {
          const metadata = extractPackageMetadata(clean)
          expect(expectedMetadata, label).not.toBeNull()
          expect(metadata.name, label).toBe(expectedMetadata?.name)
          expect(metadata.repository, label).toBe(expectedMetadata?.repository)
          expect(metadata.version, label).toBe('0.3.1')
          // 即使 version 仍是 0.3.1、其余字段合法，身份不匹配也必须由默认分支受托守卫拒绝。
          expect(
            () =>
              validateRelease({
                ...stableInput,
                name: metadata.name,
                repository: metadata.repository,
                version: metadata.version,
              }),
            label
          ).toThrow(/发布包身份/)
        }
      }
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('CLI：rebuild、metadata、verify 成功退出 0；失败写 stderr 且非零退出', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'artifact-cli-'))
    try {
      const raw = join(baseDir, 'package')
      const clean = join(baseDir, 'publish-package')
      const outputFile = join(baseDir, 'github-output.txt')
      writeRawArtifact(raw)
      const rebuild = spawnSync(
        process.execPath,
        [artifactScript, 'rebuild', '--source', raw, '--destination', clean],
        { encoding: 'utf8', timeout: 15000 }
      )
      expect(rebuild.status, rebuild.stderr).toBe(0)
      expect(rebuild.stdout).toContain('已按受托白名单重建发布制品')
      expect(rebuild.stdout).toContain('7 个文件')

      const env: Record<string, string | undefined> = {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
      }
      const metadata = spawnSync(
        process.execPath,
        [artifactScript, 'metadata', '--directory', clean],
        { encoding: 'utf8', timeout: 15000, env }
      )
      expect(metadata.status, metadata.stderr).toBe(0)
      expect(metadata.stdout).toContain('已从受托清洗后的制品读取发布元数据')
      expect(metadata.stdout).toContain('name=vue3-giant-tree-wasm')
      expect(metadata.stdout).toContain('version=0.3.1')
      expect(metadata.stdout).toContain(
        'repository=jktantan/vue3-giant-tree-wasm'
      )
      expect(readFileSync(outputFile, 'utf8')).toBe(
        'version=0.3.1\nname=vue3-giant-tree-wasm\nrepository=jktantan/vue3-giant-tree-wasm\n'
      )

      const verify = spawnSync(
        process.execPath,
        [artifactScript, 'verify', '--directory', clean],
        { encoding: 'utf8', timeout: 15000 }
      )
      expect(verify.status, verify.stderr).toBe(0)
      expect(verify.stdout).toContain('发布制品受托校验通过')

      writeFileSync(join(clean, '.npmrc'), 'loglevel=silent\n')
      const failedOutput = join(baseDir, 'github-output-failed.txt')
      const failedMetadata = spawnSync(
        process.execPath,
        [artifactScript, 'metadata', '--directory', clean],
        {
          encoding: 'utf8',
          timeout: 15000,
          env: { ...process.env, GITHUB_OUTPUT: failedOutput },
        }
      )
      expect(failedMetadata.status).toBe(1)
      expect(failedMetadata.stdout).toBe('')
      expect(failedMetadata.stderr).toContain('发布制品处理失败')
      expect(existsSync(failedOutput)).toBe(false)

      const failedVerify = spawnSync(
        process.execPath,
        [artifactScript, 'verify', '--directory', clean],
        { encoding: 'utf8', timeout: 15000 }
      )
      expect(failedVerify.status).toBe(1)
      expect(failedVerify.stdout).toBe('')
      expect(failedVerify.stderr).toContain('发布制品处理失败')

      const missingCommand = spawnSync(process.execPath, [artifactScript], {
        encoding: 'utf8',
        timeout: 15000,
      })
      expect(missingCommand.status).toBe(1)
      expect(missingCommand.stderr).toContain('发布制品处理失败')
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })
})

describe('发布工作流与 npm 发布安全契约', () => {
  const workflowPath = resolve(repoRoot, '.github/workflows/publish-npm.yml')
  const workflowSource = readFileSync(workflowPath, 'utf8')
  const workflow = asMapping(parseYaml(workflowSource), 'workflow')
  const onConfig = asMapping(workflow.on, 'on')
  const jobs = asMapping(workflow.jobs, 'jobs')
  const buildJob = asMapping(jobs.build, 'jobs.build')
  const publishJob = asMapping(jobs.publish, 'jobs.publish')
  const buildSteps = asSequence(buildJob.steps, 'build.steps').map(
    (step, index) => asMapping(step, 'build.steps[' + index + ']')
  )
  const publishSteps = asSequence(publishJob.steps, 'publish.steps').map(
    (step, index) => asMapping(step, 'publish.steps[' + index + ']')
  )
  const buildRunSteps = buildSteps.filter(step => typeof step.run === 'string')
  const publishRunSteps = publishSteps.filter(
    step => typeof step.run === 'string'
  )
  const stepByName = (steps: YamlMappingValue[], name: string) => {
    const found = steps.find(step => step.name === name)
    if (!found) throw new Error('缺少步骤: ' + name)
    return found
  }
  const expectNoLifecycleKeys = (
    value: YamlValue | undefined,
    label: string
  ) => {
    if (value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach((entry, index) =>
        expectNoLifecycleKeys(entry, label + '[' + index + ']')
      )
      return
    }
    for (const [key, child] of Object.entries(value)) {
      expect(key, label + ' 不应包含会改变失败语义的键 ' + key).not.toBe('if')
      expect(key, label + ' 不应包含 continue-on-error').not.toBe(
        'continue-on-error'
      )
      expectNoLifecycleKeys(child, label + '.' + key)
    }
  }

  const expectedPins = [
    {
      action: 'actions/checkout',
      version: 'v5.1.0',
      sha: 'fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
      count: 2,
    },
    {
      action: 'pnpm/action-setup',
      version: 'v5.0.0',
      sha: 'fc06bc1257f339d1d5d8b3a19a8cae5388b55320',
      count: 1,
    },
    {
      action: 'actions/setup-node',
      version: 'v5.0.0',
      sha: 'a0853c24544627f65ddf259abe73b1d18a591444',
      count: 2,
    },
    {
      action: 'actions/upload-artifact',
      version: 'v5.0.0',
      sha: '330a01c490aca151604b8cf639adc76d48f6c5d4',
      count: 1,
    },
    {
      action: 'actions/download-artifact',
      version: 'v5.0.0',
      sha: '634f93cb2916e3fdff6788551b99b062d0335ce0',
      count: 1,
    },
  ]

  const rebuildCommand =
    'node trusted/scripts/npm-publish-artifact.mjs rebuild --source package --destination publish-package'
  const metadataCommand =
    'node trusted/scripts/npm-publish-artifact.mjs metadata --directory publish-package'
  const verifyCommand =
    'node ../trusted/scripts/npm-publish-artifact.mjs verify --directory .'
  const npmPublishCommand =
    'npm publish --registry=https://registry.npmjs.org/ --userconfig "$NPM_CONFIG_USERCONFIG" --provenance --access public --ignore-scripts'
  const publishCommand = verifyCommand + ' && ' + npmPublishCommand
  const stageCommand =
    'mkdir -p release-artifact && cp package.json README.md LICENSE release-artifact/ && cp -R dist scss release-artifact/'

  it('唯一触发事件是 release.types=[published]，没有 push / tag / pull_request / workflow_dispatch 等发布入口', () => {
    expect(onConfig).toEqual({ release: { types: ['published'] } })
    expect(Object.keys(onConfig)).toEqual(['release'])
    expect(Object.keys(workflow).sort()).toEqual([
      'concurrency',
      'jobs',
      'name',
      'on',
      'permissions',
    ])
    expect(Object.keys(jobs).sort()).toEqual(['build', 'publish'])
    expect(workflow.name).toBe('Publish to npm')
    expect(workflow).not.toHaveProperty('env')
    expect(workflow).not.toHaveProperty('defaults')
  })

  it('权限最小化：顶层 permissions 为空，build 仅 contents:read，publish 仅 contents:read + id-token:write', () => {
    expect(workflow.permissions).toEqual({})
    expect(buildJob.permissions).toEqual({ contents: 'read' })
    expect(publishJob.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
    })
    expect(JSON.stringify(buildJob)).not.toMatch(
      /id-token|secrets|NPM_TOKEN|NODE_AUTH_TOKEN/
    )
    expect(buildJob).not.toHaveProperty('env')
    expect(publishJob).not.toHaveProperty('env')
  })

  it('按 release tag 串行化 concurrency 且 cancel-in-progress:false', () => {
    expect(workflow.concurrency).toEqual({
      group: 'npm-publish-' + gh('github.event.release.tag_name'),
      'cancel-in-progress': false,
    })
  })

  it('所有 Action 固定到完整 commit SHA 并注明版本，由 dependabot 跟踪更新', () => {
    const uses = [...buildSteps, ...publishSteps]
      .map(step => step.uses)
      .filter((value): value is string => typeof value === 'string')
    for (const pin of expectedPins) {
      const exact = pin.action + '@' + pin.sha
      expect(uses.filter(value => value === exact).length).toBe(pin.count)
      expect(workflowSource).toContain(exact + ' # ' + pin.version)
    }
    expect(uses.length).toBe(
      expectedPins.reduce((sum, pin) => sum + pin.count, 0)
    )
    for (const value of uses)
      expect(value).toMatch(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/)
    const dependabot = readFileSync(
      resolve(repoRoot, '.github/dependabot.yml'),
      'utf8'
    )
    expect(dependabot).toContain('package-ecosystem: github-actions')
  })

  it('所有步骤与 job 都没有 if / continue-on-error，失败会阻止后续步骤', () => {
    expectNoLifecycleKeys(buildJob, 'buildJob')
    expectNoLifecycleKeys(publishJob, 'publishJob')
    expect(workflowSource).not.toContain('continue-on-error')
  })

  it('build job 顺序：checkout 发布 tag -> pnpm 9 -> Node 20 -> 版本守卫 -> frozen install -> release WASM -> lib build -> consumer verify -> stage -> upload', () => {
    expect(buildJob['runs-on']).toBe('ubuntu-latest')
    expect(buildJob).not.toHaveProperty('needs')
    expect(buildSteps.map(step => step.name)).toEqual([
      'Checkout release tag',
      'Setup pnpm',
      'Setup Node.js',
      'Validate stable release version',
      'Install dependencies',
      'Build release WASM',
      'Build library',
      'Verify npm consumer',
      'Stage npm package files',
      'Upload npm package artifact',
    ])
    const checkout = stepByName(buildSteps, 'Checkout release tag')
    expect(checkout.uses).toBe(
      'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09'
    )
    expect(checkout.with).toEqual({
      ref: 'refs/tags/' + gh('github.event.release.tag_name'),
      'persist-credentials': false,
    })
    expect(checkout.with?.ref).not.toBe(gh('github.event.release.tag_name'))

    expect(stepByName(buildSteps, 'Setup pnpm').with).toEqual({ version: 9 })
    expect(stepByName(buildSteps, 'Setup Node.js').with).toEqual({
      'node-version': '20',
      'registry-url': 'https://registry.npmjs.org',
      cache: 'pnpm',
    })
    expect(
      stepByName(buildSteps, 'Validate stable release version')
    ).toMatchObject({
      id: 'version_guard',
      env: {
        RELEASE_TAG: gh('github.event.release.tag_name'),
        RELEASE_IS_DRAFT: gh('github.event.release.draft'),
        RELEASE_IS_PRERELEASE: gh('github.event.release.prerelease'),
      },
      run: 'node scripts/check-release-version.mjs',
    })
    expect(stepByName(buildSteps, 'Install dependencies').run).toBe(
      'pnpm install --frozen-lockfile'
    )
    expect(stepByName(buildSteps, 'Build release WASM').run).toBe(
      'pnpm asbuild:release'
    )
    expect(stepByName(buildSteps, 'Build library').run).toBe('pnpm lib:build')
    expect(stepByName(buildSteps, 'Verify npm consumer').run).toBe(
      'pnpm verify:consumer'
    )
    expect(stepByName(buildSteps, 'Stage npm package files').run).toBe(
      stageCommand
    )
    expect(stepByName(buildSteps, 'Upload npm package artifact')).toMatchObject(
      {
        uses: 'actions/upload-artifact@330a01c490aca151604b8cf639adc76d48f6c5d4',
        with: {
          name: 'npm-package',
          path: 'release-artifact/',
          'if-no-files-found': 'error',
          'retention-days': 1,
        },
      }
    )
    const guardIndex = buildSteps.findIndex(step => step.id === 'version_guard')
    for (const name of [
      'Install dependencies',
      'Build release WASM',
      'Build library',
      'Verify npm consumer',
      'Stage npm package files',
      'Upload npm package artifact',
    ]) {
      expect(guardIndex).toBeLessThan(
        buildSteps.indexOf(stepByName(buildSteps, name))
      )
    }
    expect(JSON.stringify(buildJob)).not.toMatch(
      /npm publish|NODE_AUTH_TOKEN|NPM_TOKEN|secrets\./
    )
  })

  it('build 暂存仅包含 package.json、README.md、LICENSE、dist、scss；不含 build/、.verify-consumer/、node_modules/ 等', () => {
    for (const expected of [
      'package.json',
      'README.md',
      'LICENSE',
      'dist',
      'scss',
    ]) {
      expect(stageCommand).toContain(expected)
    }
    for (const forbidden of [
      'build',
      '.verify-consumer',
      'node_modules',
      '.git',
      'tests',
      'scripts',
    ]) {
      expect(stageCommand).not.toContain(forbidden)
    }
    const packageJson = JSON.parse(
      readFileSync(resolve(repoRoot, 'package.json'), 'utf8')
    ) as { files?: string[] }
    expect(packageJson.files).toEqual(['dist', 'scss'])
  })

  it('publish job 是依赖 build 的独立新 runner：不 checkout release tag、不安装依赖、不构建/校验消费者，只处理清洗制品并发布', () => {
    expect(publishJob.needs).toBe('build')
    expect(publishJob['runs-on']).toBe('ubuntu-latest')
    expect(publishSteps.map(step => step.name)).toEqual([
      'Checkout trusted scripts',
      'Setup Node.js',
      'Download npm package artifact',
      'Rebuild trusted npm publish tree',
      'Read package metadata from sanitized artifact',
      'Validate stable release version and package identity',
      'Publish to npmjs',
    ])
    const checkout = stepByName(publishSteps, 'Checkout trusted scripts')
    expect(checkout.uses).toBe(
      'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09'
    )
    expect(checkout.with).toEqual({
      ref: gh('github.event.repository.default_branch'),
      path: 'trusted',
      'sparse-checkout': 'scripts/',
      'sparse-checkout-cone-mode': false,
      'persist-credentials': false,
    })
    expect(JSON.stringify(checkout)).not.toContain('refs/tags')
    expect(stepByName(publishSteps, 'Setup Node.js').with).toEqual({
      'node-version': '20',
      'registry-url': 'https://registry.npmjs.org',
    })
    expect(
      stepByName(publishSteps, 'Download npm package artifact')
    ).toMatchObject({
      uses: 'actions/download-artifact@634f93cb2916e3fdff6788551b99b062d0335ce0',
      with: { name: 'npm-package', path: 'package' },
    })
    const publishForbidden =
      /pnpm|asbuild|lib:build|verify:consumer|frozen-lockfile|release-artifact|checkout@.*refs\/tags/
    expect(JSON.stringify(publishJob)).not.toMatch(publishForbidden)
    expect(publishRunSteps.map(step => step.run)).toEqual([
      rebuildCommand,
      metadataCommand,
      'node trusted/scripts/check-release-version.mjs',
      publishCommand,
    ])
    const rebuildIndex = publishSteps.findIndex(
      step => step.id === 'rebuild_artifact'
    )
    const metadataIndex = publishSteps.findIndex(
      step => step.id === 'package_metadata'
    )
    const guardIndex = publishSteps.findIndex(
      step => step.id === 'version_guard'
    )
    const publishIndex = publishSteps.findIndex(
      step => step.name === 'Publish to npmjs'
    )
    expect(rebuildIndex).toBeGreaterThan(-1)
    expect(rebuildIndex).toBeLessThan(metadataIndex)
    expect(metadataIndex).toBeLessThan(guardIndex)
    expect(guardIndex).toBeLessThan(publishIndex)
  })

  it('publish job 从清洗后的制品提取元数据并交给默认分支的受托版本守卫校验身份与版本', () => {
    expect(
      stepByName(publishSteps, 'Rebuild trusted npm publish tree')
    ).toMatchObject({
      id: 'rebuild_artifact',
      run: rebuildCommand,
    })
    expect(
      stepByName(publishSteps, 'Read package metadata from sanitized artifact')
    ).toMatchObject({
      id: 'package_metadata',
      run: metadataCommand,
    })
    expect(
      stepByName(
        publishSteps,
        'Validate stable release version and package identity'
      )
    ).toMatchObject({
      id: 'version_guard',
      env: {
        RELEASE_TAG: gh('github.event.release.tag_name'),
        RELEASE_IS_DRAFT: gh('github.event.release.draft'),
        RELEASE_IS_PRERELEASE: gh('github.event.release.prerelease'),
        PACKAGE_VERSION: gh('steps.package_metadata.outputs.version'),
        PACKAGE_NAME: gh('steps.package_metadata.outputs.name'),
        PACKAGE_REPOSITORY: gh('steps.package_metadata.outputs.repository'),
      },
      run: 'node trusted/scripts/check-release-version.mjs',
    })
  })

  it('Publish 是唯一可访问 secrets.NPM_TOKEN 的步骤，仅在 env 注入 NODE_AUTH_TOKEN；使用显式 npmjs registry、受信任 userconfig、provenance 与 --ignore-scripts', () => {
    const publishStep = stepByName(publishSteps, 'Publish to npmjs')
    expect(publishStep.env).toEqual({
      NODE_AUTH_TOKEN: gh('secrets.NPM_TOKEN'),
      NPM_CONFIG_USERCONFIG: gh('runner.temp') + '/.npmrc',
    })
    expect(publishStep['working-directory']).toBe('publish-package')
    expect(publishStep.run).toBe(publishCommand)
    const run = asText(publishStep.run, 'publish.run')
    expect(run.indexOf(verifyCommand)).toBe(0)
    expect(run.indexOf('npm publish')).toBeGreaterThan(
      run.indexOf(verifyCommand)
    )
    expect(run).toContain('--registry=https://registry.npmjs.org/')
    expect(run).toContain('--userconfig "$NPM_CONFIG_USERCONFIG"')
    expect(run).toContain('--provenance --access public --ignore-scripts')
    expect(run.endsWith('--ignore-scripts')).toBe(true)
    expect(run).not.toMatch(/github\.event|secrets\./)
    expect(run).not.toContain('publish-package/package.json')

    for (const step of publishSteps.slice(0, -1)) {
      expect(JSON.stringify(step)).not.toMatch(
        /secrets|NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_USERCONFIG/
      )
    }
    expect(JSON.stringify(buildSteps)).not.toMatch(
      /secrets|NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_USERCONFIG/
    )
    const secretReferences =
      workflowSource.match(/secrets\.[A-Za-z0-9_]+/g) ?? []
    expect(secretReferences).toEqual(['secrets.NPM_TOKEN'])
    expect(workflowSource).toContain(
      'NODE_AUTH_TOKEN: ' + gh('secrets.NPM_TOKEN')
    )
    expect(workflowSource).toContain(
      'NPM_CONFIG_USERCONFIG: ' + gh('runner.temp') + '/.npmrc'
    )
    const publishUses = publishSteps.filter(
      step => typeof step.uses === 'string'
    )
    expect(publishUses.map(step => step.uses)).toEqual([
      'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
      'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444',
      'actions/download-artifact@634f93cb2916e3fdff6788551b99b062d0335ce0',
    ])
  })

  it('Release 事件字段只通过受控 env / concurrency / checkout ref 传入，绝不拼接进任何 run 脚本', () => {
    const eventLines = workflowSource
      .split(/\r?\n/)
      .map(line => stripYamlComment(line).trim())
      .filter(line => line.includes('github.event'))
    expect(eventLines).toEqual([
      'group: npm-publish-' + gh('github.event.release.tag_name'),
      'ref: refs/tags/' + gh('github.event.release.tag_name'),
      'RELEASE_TAG: ' + gh('github.event.release.tag_name'),
      'RELEASE_IS_DRAFT: ' + gh('github.event.release.draft'),
      'RELEASE_IS_PRERELEASE: ' + gh('github.event.release.prerelease'),
      'ref: ' + gh('github.event.repository.default_branch'),
      'RELEASE_TAG: ' + gh('github.event.release.tag_name'),
      'RELEASE_IS_DRAFT: ' + gh('github.event.release.draft'),
      'RELEASE_IS_PRERELEASE: ' + gh('github.event.release.prerelease'),
    ])
    for (const step of [...buildSteps, ...publishSteps]) {
      if (typeof step.run === 'string') {
        expect(step.run).not.toContain('github.event')
        expect(step.run).not.toContain('$' + '{{')
      }
    }
  })

  it('真实 git 回归：checkout 使用 refs/tags/<tag> 命名空间，同名分支指向不同 commit 时仍解析到 Release tag', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'release-tag-ref-'))
    try {
      const runGit = (args: string[]) => {
        const result = spawnSync('git', args, {
          cwd: baseDir,
          encoding: 'utf8',
          timeout: 15000,
        })
        expect(result.status, result.stderr || result.stdout).toBe(0)
        return result.stdout.trim()
      }
      runGit(['init', '-q'])
      runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'])
      runGit(['config', 'user.email', 'release-test@example.invalid'])
      runGit(['config', 'user.name', 'Release Test'])
      writeFileSync(join(baseDir, 'release.txt'), 'from tag\n')
      runGit(['add', 'release.txt'])
      runGit(['commit', '-q', '-m', 'tag commit'])
      runGit(['tag', 'v0.3.1'])
      writeFileSync(join(baseDir, 'release.txt'), 'from branch\n')
      runGit(['add', 'release.txt'])
      runGit(['commit', '-q', '-m', 'branch commit'])
      runGit(['branch', 'v0.3.1'])

      const tagCommit = runGit(['rev-parse', 'refs/tags/v0.3.1^{commit}'])
      const branchCommit = runGit(['rev-parse', 'refs/heads/v0.3.1'])
      expect(tagCommit).not.toBe(branchCommit)

      const buildCheckout = stepByName(buildSteps, 'Checkout release tag')
      const checkoutWith = asMapping(buildCheckout.with, 'build checkout.with')
      const workflowCheckoutRef = asText(checkoutWith.ref, 'build checkout.ref')
      const resolvedRef = workflowCheckoutRef
        .split(gh('github.event.release.tag_name'))
        .join('v0.3.1')
      expect(resolvedRef).toBe('refs/tags/v0.3.1')
      expect(resolvedRef.startsWith('refs/tags/')).toBe(true)
      expect(runGit(['rev-parse', resolvedRef + '^{commit}'])).toBe(tagCommit)
      expect(runGit(['show', resolvedRef + ':release.txt'])).toBe('from tag')
      expect(runGit(['show', 'refs/heads/v0.3.1:release.txt'])).toBe(
        'from branch'
      )
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('真实 npm 配置探针：原始制品中的恶意 .npmrc 会被 npm 解析并覆盖受信任 userconfig，受托重建后无 .npmrc 且不再生效', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'npmrc-probe-'))
    try {
      const rawMalicious = join(baseDir, 'raw-malicious')
      writeRawArtifact(rawMalicious)
      const maliciousNpmrc =
        'loglevel=silent\nregistry=https://evil.invalid/\n//registry.npmjs.org/:_authToken=' +
        '$' +
        '{LEAK_SECRET}\n'
      writeFileSync(join(rawMalicious, '.npmrc'), maliciousNpmrc)
      const trustedConfig = join(baseDir, 'trusted.npmrc')
      writeFileSync(
        trustedConfig,
        'loglevel=notice\nregistry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=' +
          automationProbeToken +
          '\n'
      )

      const npmEnv: Record<string, string | undefined> = { ...process.env }
      for (const key of Object.keys(npmEnv)) {
        if (/^npm_config_(loglevel|userconfig|registry)$/i.test(key)) {
          delete npmEnv[key]
        }
      }
      delete npmEnv.NODE_AUTH_TOKEN
      delete npmEnv.NPM_TOKEN
      delete npmEnv.GITHUB_OUTPUT
      npmEnv.NODE_AUTH_TOKEN = 'probe-token-not-real'
      npmEnv.LEAK_SECRET = 'leaked-probe-secret'
      const probe = (cwd: string) =>
        spawnSync(
          'npm',
          [
            'config',
            'get',
            'loglevel',
            '--userconfig',
            trustedConfig,
            '--registry=https://registry.npmjs.org/',
          ],
          {
            cwd,
            env: npmEnv,
            encoding: 'utf8',
            timeout: 30000,
            shell: process.platform === 'win32',
          }
        )

      const rawProbe = probe(rawMalicious)
      expect(rawProbe.status, rawProbe.stderr || rawProbe.stdout).toBe(0)
      expect(rawProbe.stdout.trim()).toBe('silent')

      const rejectedDestination = join(baseDir, 'rejected-clean')
      expect(() =>
        rebuildArtifact({
          sourceDir: rawMalicious,
          destinationDir: rejectedDestination,
        })
      ).toThrow(/隐藏条目.*\.npmrc/)
      expect(existsSync(rejectedDestination)).toBe(false)

      rmSync(join(rawMalicious, '.npmrc'))
      const clean = join(baseDir, 'clean')
      rebuildArtifact({ sourceDir: rawMalicious, destinationDir: clean })
      expect(existsSync(join(clean, '.npmrc'))).toBe(false)
      expect(listTree(clean)).toEqual(cleanTreeFiles)

      const cleanProbe = probe(clean)
      expect(cleanProbe.status, cleanProbe.stderr || cleanProbe.stdout).toBe(0)
      expect(cleanProbe.stdout.trim()).toBe('notice')

      // 变异验证：若绕开重建把恶意 .npmrc 重新放回清洗树，真实 npm 会再次读取它；受托 verify 必须拦截。
      writeFileSync(join(clean, '.npmrc'), maliciousNpmrc)
      const reintroducedProbe = probe(clean)
      expect(
        reintroducedProbe.status,
        reintroducedProbe.stderr || reintroducedProbe.stdout
      ).toBe(0)
      expect(reintroducedProbe.stdout.trim()).toBe('silent')
      expect(() => verifyPublishTree(clean)).toThrow(/隐藏条目.*\.npmrc/)
      expect(() => extractPackageMetadata(clean)).toThrow(/隐藏条目.*\.npmrc/)
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  }, 60000)

  it('真实工作流 Publish 命令门禁：受托清洗树才调用 npm（假 npm 记录参数），重新引入 .npmrc 或篡改清单时 verify 失败且绝不会调用 npm', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'publish-gate-'))
    try {
      mkdirSync(join(baseDir, 'trusted', 'scripts'), { recursive: true })
      copyFileSync(
        resolve(repoRoot, 'scripts/check-release-version.mjs'),
        join(baseDir, 'trusted', 'scripts', 'check-release-version.mjs')
      )
      copyFileSync(
        artifactScript,
        join(baseDir, 'trusted', 'scripts', 'npm-publish-artifact.mjs')
      )
      writeRawArtifact(join(baseDir, 'package'))
      const rebuildResult = spawnSync(rebuildCommand, {
        cwd: baseDir,
        encoding: 'utf8',
        timeout: 30000,
        shell: true,
      })
      expect(
        rebuildResult.status,
        rebuildResult.stderr || rebuildResult.stdout
      ).toBe(0)
      const cleanDir = join(baseDir, 'publish-package')
      expect(listTree(cleanDir)).toEqual(cleanTreeFiles)

      const fakeBin = join(baseDir, 'fake-bin')
      mkdirSync(fakeBin)
      const spyLog = join(baseDir, 'npm-spy.log')
      if (process.platform === 'win32') {
        writeFileSync(
          join(fakeBin, 'npm.cmd'),
          '@echo off\r\necho %* >> "%NPM_SPY_LOG%"\r\nexit /b 0\r\n'
        )
      } else {
        const fakeNpm = join(fakeBin, 'npm')
        writeFileSync(fakeNpm, '#!/bin/sh\necho "$*" >> "$NPM_SPY_LOG"\n')
        chmodSync(fakeNpm, 0o755)
      }
      const trustedConfig = join(baseDir, 'trusted.npmrc')
      writeFileSync(
        trustedConfig,
        'loglevel=notice\nregistry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=' +
          automationProbeToken +
          '\n'
      )
      const materializedCommand = publishCommand
        .split('$NPM_CONFIG_USERCONFIG')
        .join(trustedConfig)
      const publishEnv: Record<string, string | undefined> = { ...process.env }
      const pathKey =
        Object.keys(publishEnv).find(key => key.toLowerCase() === 'path') ||
        'PATH'
      publishEnv[pathKey] =
        fakeBin +
        (process.platform === 'win32' ? ';' : ':') +
        (publishEnv[pathKey] || '')
      publishEnv.NODE_AUTH_TOKEN = 'probe-token-not-real'
      publishEnv.NPM_CONFIG_USERCONFIG = trustedConfig
      publishEnv.NPM_SPY_LOG = spyLog
      delete publishEnv.GITHUB_OUTPUT
      const runPublishCommand = () =>
        spawnSync(materializedCommand, {
          cwd: cleanDir,
          env: publishEnv,
          encoding: 'utf8',
          timeout: 30000,
          shell: true,
        })
      const hooks = [
        'preinstall',
        'install',
        'postinstall',
        'prepare',
        'prepack',
        'prepublishOnly',
      ]
      const markers = () =>
        hooks.filter(hook => existsSync(join(cleanDir, hook + '.ran')))

      const cleanRun = runPublishCommand()
      expect(cleanRun.status, cleanRun.stderr || cleanRun.stdout).toBe(0)
      expect(existsSync(spyLog)).toBe(true)
      expect(readFileSync(spyLog, 'utf8')).toContain('publish')
      expect(readFileSync(spyLog, 'utf8')).toContain('--provenance')
      expect(readFileSync(spyLog, 'utf8')).toContain('--ignore-scripts')
      expect(markers()).toEqual([])

      rmSync(spyLog, { force: true })
      writeFileSync(join(cleanDir, '.npmrc'), 'loglevel=silent\n')
      const rootNpmrcRun = runPublishCommand()
      expect(rootNpmrcRun.status).not.toBe(0)
      expect(existsSync(spyLog)).toBe(false)
      expect(rootNpmrcRun.stderr).toContain('发布制品处理失败')
      rmSync(join(cleanDir, '.npmrc'))

      writeFileSync(join(cleanDir, 'dist', '.npmrc'), 'loglevel=silent\n')
      const nestedNpmrcRun = runPublishCommand()
      expect(nestedNpmrcRun.status).not.toBe(0)
      expect(existsSync(spyLog)).toBe(false)
      expect(nestedNpmrcRun.stderr).toContain('发布制品处理失败')
      rmSync(join(cleanDir, 'dist', '.npmrc'))

      const manifestPath = join(cleanDir, 'package.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
        string,
        unknown
      >
      manifest.scripts = { prepare: 'node dist/hostile.cjs prepare' }
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
      const scriptsRun = runPublishCommand()
      expect(scriptsRun.status).not.toBe(0)
      expect(existsSync(spyLog)).toBe(false)
      expect(scriptsRun.stderr).toContain('仍包含 scripts')
      expect(markers()).toEqual([])
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  }, 60000)

  it('离线 npm publish 对照：未清洗清单即使带 --ignore-scripts 仍执行 prepare；受托重建并移除 scripts 后任何生命周期脚本都不执行', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'npm-publish-ignore-scripts-'))
    try {
      const raw = join(baseDir, 'raw')
      writeRawArtifact(raw, { publishConfig: { access: 'restricted' } })
      const clean = join(baseDir, 'clean')
      rebuildArtifact({ sourceDir: raw, destinationDir: clean })

      const emptyConfig = join(baseDir, 'trusted.npmrc')
      writeFileSync(emptyConfig, 'loglevel=error\n')
      const npmEnv: Record<string, string | undefined> = { ...process.env }
      for (const key of ['NODE_AUTH_TOKEN', 'NPM_TOKEN', 'GITHUB_OUTPUT']) {
        delete npmEnv[key]
      }
      npmEnv.npm_config_userconfig = emptyConfig
      npmEnv.npm_config_cache = join(baseDir, 'npm-cache')
      npmEnv.npm_config_offline = 'true'
      npmEnv.npm_config_audit = 'false'
      npmEnv.npm_config_fund = 'false'
      npmEnv.npm_config_update_notifier = 'false'
      const runPublish = (fixtureDir: string) =>
        spawnSync(
          'npm',
          [
            'publish',
            '--provenance',
            '--access',
            'public',
            '--ignore-scripts',
            '--dry-run',
            '--offline',
            '--json',
          ],
          {
            cwd: fixtureDir,
            env: npmEnv,
            encoding: 'utf8',
            timeout: 30000,
            shell: process.platform === 'win32',
          }
        )
      const markersIn = (fixtureDir: string) =>
        [
          'preinstall',
          'install',
          'postinstall',
          'prepare',
          'prepack',
          'prepublishOnly',
        ].filter(hook => existsSync(join(fixtureDir, hook + '.ran')))

      const rawResult = runPublish(raw)
      expect(rawResult.status, rawResult.stderr || rawResult.stdout).toBe(0)
      expect(markersIn(raw)).toEqual(['prepare'])

      const cleanResult = runPublish(clean)
      expect(cleanResult.status, cleanResult.stderr || cleanResult.stdout).toBe(
        0
      )
      expect(markersIn(clean)).toEqual([])
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  }, 60000)

  it('端到端 CLI：metadata 输出交默认分支受托守卫；合法身份通过，篡改包名或仓库即使 version 仍为 0.3.1 也被守卫阻断', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'metadata-to-guard-'))
    try {
      const raw = join(baseDir, 'package')
      const clean = join(baseDir, 'publish-package')
      writeRawArtifact(raw)
      rebuildArtifact({ sourceDir: raw, destinationDir: clean })
      const manifestPath = join(clean, 'package.json')
      const original = readFileSync(manifestPath, 'utf8')
      const baseEnv: Record<string, string | undefined> = { ...process.env }
      for (const key of [
        'RELEASE_TAG',
        'RELEASE_IS_DRAFT',
        'RELEASE_IS_PRERELEASE',
        'PACKAGE_VERSION',
        'PACKAGE_NAME',
        'PACKAGE_REPOSITORY',
        'GITHUB_OUTPUT',
      ]) {
        delete baseEnv[key]
      }
      const runMetadata = (outputFile: string) => {
        rmSync(outputFile, { force: true })
        return spawnSync(
          process.execPath,
          [artifactScript, 'metadata', '--directory', clean],
          {
            encoding: 'utf8',
            timeout: 15000,
            env: { ...baseEnv, GITHUB_OUTPUT: outputFile },
          }
        )
      }
      const parseOutputs = (outputFile: string) => {
        const values: Record<string, string> = {}
        for (const line of readFileSync(outputFile, 'utf8')
          .trimEnd()
          .split('\n')) {
          const index = line.indexOf('=')
          expect(index, line).toBeGreaterThan(0)
          values[line.slice(0, index)] = line.slice(index + 1)
        }
        return values
      }
      const runGuard = (metadata: Record<string, string>) =>
        spawnSync(process.execPath, [guardScript], {
          encoding: 'utf8',
          timeout: 15000,
          env: {
            ...baseEnv,
            RELEASE_TAG: 'v0.3.1',
            RELEASE_IS_DRAFT: 'false',
            RELEASE_IS_PRERELEASE: 'false',
            PACKAGE_VERSION: metadata.version,
            PACKAGE_NAME: metadata.name,
            PACKAGE_REPOSITORY: metadata.repository,
          },
        })

      const goodOutput = join(baseDir, 'good-output.txt')
      const goodMetadata = runMetadata(goodOutput)
      expect(goodMetadata.status, goodMetadata.stderr).toBe(0)
      expect(goodMetadata.stdout).toContain('name=vue3-giant-tree-wasm')
      const good = parseOutputs(goodOutput)
      expect(good).toEqual({
        version: '0.3.1',
        name: 'vue3-giant-tree-wasm',
        repository: 'jktantan/vue3-giant-tree-wasm',
      })
      const goodGuard = runGuard(good)
      expect(goodGuard.status, goodGuard.stderr).toBe(0)
      expect(goodGuard.stdout).toContain(
        '发布包 vue3-giant-tree-wasm（jktantan/vue3-giant-tree-wasm）身份校验通过'
      )

      const badCases: [string, Record<string, unknown>][] = [
        ['包名被篡改为 evil-package', { name: 'evil-package' }],
        [
          'repository 指向其他 GitHub 仓库',
          { repository: 'https://github.com/attacker/vue3-giant-tree-wasm' },
        ],
      ]
      for (const [label, patch] of badCases) {
        writeFileSync(
          manifestPath,
          JSON.stringify({ ...JSON.parse(original), ...patch }, null, 2)
        )
        const badOutput = join(baseDir, 'bad-output.txt')
        const metadata = runMetadata(badOutput)
        expect(metadata.status, label + ': ' + metadata.stderr).toBe(0)
        const bad = parseOutputs(badOutput)
        expect(bad.version, label).toBe('0.3.1')
        const guard = runGuard(bad)
        expect(guard.status, label).not.toBe(0)
        expect(guard.stdout, label).toBe('')
        expect(guard.stderr, label).toContain('发布版本守卫失败')
        expect(guard.stderr, label).toMatch(/发布包身份/)
      }

      writeFileSync(
        manifestPath,
        JSON.stringify(
          { ...JSON.parse(original), repository: undefined },
          null,
          2
        )
      )
      const missingOutput = join(baseDir, 'missing-output.txt')
      const missingMetadata = runMetadata(missingOutput)
      expect(missingMetadata.status).not.toBe(0)
      expect(missingMetadata.stderr).toContain('发布制品处理失败')
      expect(missingMetadata.stderr).toMatch(/repository/)
      expect(existsSync(missingOutput)).toBe(false)
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  }, 60000)

  it('中文发布指南与双 job 实现一致：仅允许仅授权本包的 Granular Access Token，记录 refs/tags 与受托白名单重建', () => {
    const docs = readFileSync(
      resolve(repoRoot, 'docs/npm-publishing.md'),
      'utf8'
    )
    const workflowRunPublish =
      'node ../trusted/scripts/npm-publish-artifact.mjs verify --directory . && npm publish --registry=https://registry.npmjs.org/ --userconfig "$NPM_CONFIG_USERCONFIG" --provenance --access public --ignore-scripts'
    expect(docs).toContain('Granular Access Token')
    expect(docs).toMatch(/只授予对包 `vue3-giant-tree-wasm`/)
    expect(docs).toMatch(/不要使用账户级[^\n]*Automation/)
    expect(docs).not.toMatch(
      /也可使用.*Automation|Automation token（推荐）|推荐使用.*Automation/
    )
    expect(docs).toContain('bypass 2FA')
    expect(docs).toContain('NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}')
    expect(docs).toContain('refs/tags/${{ github.event.release.tag_name }}')
    expect(docs).toContain('同名分支')
    expect(docs).toContain('sparse-checkout')
    expect(docs).toContain('`scripts/`')
    expect(docs).toContain('publish-package/')
    expect(docs).toContain(
      'node trusted/scripts/npm-publish-artifact.mjs rebuild --source package --destination publish-package'
    )
    expect(docs).toContain(
      'node trusted/scripts/npm-publish-artifact.mjs metadata --directory publish-package'
    )
    expect(docs).toContain(workflowRunPublish)
    expect(docs).toContain('scripts/npm-publish-artifact.mjs')
    expect(docs).toContain('--registry=https://registry.npmjs.org/')
    expect(docs).toContain('--userconfig "$NPM_CONFIG_USERCONFIG"')
    expect(docs).toContain('NPM_CONFIG_USERCONFIG: ${{ runner.temp }}/.npmrc')
    expect(docs).toMatch(/隐藏条目/)
    expect(docs).toMatch(/符号链接/)
    expect(docs).toContain('jktantan/vue3-giant-tree-wasm')
    expect(docs).toContain('--provenance')
    expect(docs).toContain('--ignore-scripts')
    expect(docs).not.toContain('Sanitize artifact package manifest')
    expect(docs).not.toContain(
      'Publish to npmjs`：仅此步骤注入 `NODE_AUTH_TOKEN'
    )
    expect(docs).toContain('已被 `.gitignore` 忽略')
    expect(docs).toContain('仓库根目录下的 `.verify-consumer/app`')
    expect(docs).toContain('`build/` 仅是本地/构建阶段的中间产物')
    expect(docs).toMatch(/不进入发布制品.*不随 npm tarball 上传/)
    expect(docs).toContain('npm-package')
    expect(docs).toContain('同版本不可重复发布')
    expect(docs).toContain('`EOTP`')

    const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8')
    expect(readme).toContain(
      '发布 npm 包请参阅 [npm 发布指南](docs/npm-publishing.md)。'
    )
    expect(readme.match(/docs\/npm-publishing\.md/g)?.length).toBe(1)
  })
})
