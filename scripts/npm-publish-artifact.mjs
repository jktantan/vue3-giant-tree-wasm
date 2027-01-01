#!/usr/bin/env node
// 受托的 npm 发布制品处理脚本：白名单重建、校验与元数据提取。
// 零第三方依赖；只把制品内容当作文件数据，绝不执行制品内的任何脚本。

import {
  appendFileSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeGitHubRepository } from './check-release-version.mjs'

const ALLOWED_ROOT_FILES = ['LICENSE', 'README.md', 'package.json']
const ALLOWED_ROOT_DIRECTORIES = ['dist', 'scss']
const ALLOWED_TOP_LEVEL = new Set([
  ...ALLOWED_ROOT_FILES,
  ...ALLOWED_ROOT_DIRECTORIES,
])

function describe(value) {
  if (value === undefined) return '缺失（undefined）'
  if (typeof value === 'string') return JSON.stringify(value)
  return String(value)
}

function lstatOrThrow(target, label) {
  try {
    return lstatSync(target)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(`${label}不存在：${target}`)
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`无法检查${label} ${target}：${message}`)
  }
}

function pathExists(target) {
  try {
    lstatSync(target)
    return true
  } catch (error) {
    if (error && error.code === 'ENOENT') return false
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`无法检查路径 ${target}：${message}`)
  }
}

/**
 * 校验单个制品条目的名字（不含任何目录分隔符）。
 * 拒绝空名、`.`/`..`、任何路径分隔符（/ 或 \\）、盘符冒号、隐藏项（以 . 开头）、控制字符。
 */
export function validateArtifactEntryName(name) {
  if (typeof name !== 'string' || name === '') {
    throw new Error(`制品条目名非法：不能为空（实际为 ${describe(name)}）`)
  }
  if (name === '.' || name === '..') {
    throw new Error(
      `制品条目名非法：不允许路径穿越片段 ${JSON.stringify(name)}`
    )
  }
  if (/[\\/:]/.test(name)) {
    throw new Error(
      `制品条目名非法：不允许包含路径分隔符或冒号（疑似路径穿越）${JSON.stringify(name)}`
    )
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error(
      `制品条目名非法：不允许控制字符（含换行/NUL）${JSON.stringify(name)}`
    )
  }
  if (name.startsWith('.')) {
    throw new Error(
      `制品包含未允许的隐藏条目 ${JSON.stringify(name)}（如 .npmrc/.git 等一律禁止进入发布树）`
    )
  }
  return name
}

function assertUniqueCaseInsensitive(entries, location) {
  const seen = new Map()
  for (const entry of entries) {
    const key = entry.toLowerCase()
    if (seen.has(key) && seen.get(key) !== entry) {
      throw new Error(
        `制品${location}存在大小写冲突或重复条目：${JSON.stringify(seen.get(key))} 与 ${JSON.stringify(entry)}`
      )
    }
    seen.set(key, entry)
  }
}

function readManifestObject(manifestPath) {
  let raw
  try {
    raw = readFileSync(manifestPath, 'utf8')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`无法读取制品 package.json：${message}`)
  }
  let manifest
  try {
    manifest = JSON.parse(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`制品 package.json 不是合法 JSON：${message}`)
  }
  if (
    manifest === null ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest)
  ) {
    throw new Error('制品 package.json 顶层必须是 JSON 对象')
  }
  return manifest
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function sanitizeManifest(manifest) {
  // scripts 会在 npm 生命周期中执行；publishConfig 可能篡改 registry/tag/access 等发布行为。
  // 发布 job 不执行制品脚本（--ignore-scripts）且这里彻底移除，只保留纯数据发布清单。
  delete manifest.scripts
  delete manifest.publishConfig
  return manifest
}

function walkAllowedDirectory(rootDir, relDir) {
  const files = []
  const directories = []
  const absDir = join(rootDir, ...relDir.split('/'))
  const entries = readdirSync(absDir)
  assertUniqueCaseInsensitive(entries, `目录 ${relDir}/ `)
  for (const name of entries.sort()) {
    validateArtifactEntryName(name)
    const absolute = join(absDir, name)
    const relativePath = `${relDir}/${name}`
    const stat = lstatOrThrow(absolute, `制品条目 ${relativePath}`)
    if (stat.isSymbolicLink()) {
      throw new Error(
        `制品包含符号链接/目录联接（按符号链接处理）：${relativePath}；只允许普通文件和真实目录`
      )
    }
    if (stat.isDirectory()) {
      directories.push(relativePath)
      const nested = walkAllowedDirectory(rootDir, relativePath)
      files.push(...nested.files)
      directories.push(...nested.directories)
    } else if (stat.isFile()) {
      files.push({ relativePath, absolute })
    } else {
      throw new Error(
        `制品包含非普通文件（FIFO、设备、套接字等）：${relativePath}；只允许普通文件和真实目录`
      )
    }
  }
  return { files, directories }
}

function validateTree(directory) {
  const rootDir = resolve(directory)
  const rootStat = lstatOrThrow(rootDir, '制品根目录')
  if (rootStat.isSymbolicLink()) {
    throw new Error(`制品根目录不能是符号链接/目录联接：${rootDir}`)
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`制品根路径必须是真实目录：${rootDir}`)
  }
  const entries = readdirSync(rootDir)
  if (entries.length === 0) {
    throw new Error(`制品根目录为空：${rootDir}`)
  }
  assertUniqueCaseInsensitive(entries, '顶层')
  for (const name of entries.sort()) {
    if (!ALLOWED_TOP_LEVEL.has(name)) {
      if (name.startsWith('.')) {
        throw new Error(
          `制品顶层包含未允许的隐藏条目 ${JSON.stringify(name)}（如 .npmrc；只允许 ${ALLOWED_ROOT_FILES.join('、')} 与 ${ALLOWED_ROOT_DIRECTORIES.join('、')} 目录）`
        )
      }
      throw new Error(
        `制品顶层包含未允许条目 ${JSON.stringify(name)}：只允许普通文件 ${ALLOWED_ROOT_FILES.join('、')} 与真实目录 ${ALLOWED_ROOT_DIRECTORIES.join('、')}`
      )
    }
  }
  for (const required of [...ALLOWED_ROOT_FILES, ...ALLOWED_ROOT_DIRECTORIES]) {
    if (!entries.includes(required)) {
      throw new Error(`制品缺少允许清单中的必需条目：${required}`)
    }
  }

  const files = []
  const directories = []
  for (const name of entries.sort()) {
    const absolute = join(rootDir, name)
    const stat = lstatOrThrow(absolute, `制品顶层条目 ${name}`)
    if (stat.isSymbolicLink()) {
      throw new Error(
        `制品顶层条目 ${JSON.stringify(name)} 是符号链接/目录联接；只允许普通文件和真实目录`
      )
    }
    if (ALLOWED_ROOT_FILES.includes(name)) {
      if (!stat.isFile()) {
        throw new Error(
          `制品顶层条目 ${JSON.stringify(name)} 必须是普通文件，不能是目录或其他类型`
        )
      }
      files.push({ relativePath: name, absolute })
    } else if (ALLOWED_ROOT_DIRECTORIES.includes(name)) {
      if (!stat.isDirectory()) {
        throw new Error(
          `制品顶层条目 ${JSON.stringify(name)} 必须是真实目录，不能是文件或符号链接`
        )
      }
      directories.push(name)
      const nested = walkAllowedDirectory(rootDir, name)
      files.push(...nested.files)
      directories.push(...nested.directories)
    }
  }
  const manifest = readManifestObject(join(rootDir, 'package.json'))
  return { rootDir, files, directories, manifest }
}

function ensureContained(rootDir, target, label) {
  const rel = relative(rootDir, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label}越过输出根目录（疑似路径穿越）：${target}`)
  }
  return rel
}

function unsafeStat(target, label) {
  const stat = lstatOrThrow(target, label)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label}不是普通文件（拒绝符号链接或其他类型）：${target}`)
  }
  return stat
}

/**
 * 从不受信任的下载制品重建发布树：仅按白名单复制普通文件，移除 scripts/publishConfig，
 * 拒绝隐藏项、符号链接/非普通文件、路径穿越、大小写冲突、额外或缺失条目。
 * 写入同父目录下的独占临时目录并原子重命名；失败时清理临时目录且不产生目标。
 */
export function rebuildArtifact({ sourceDir, destinationDir }) {
  if (typeof sourceDir !== 'string' || sourceDir === '') {
    throw new Error('rebuild 需要 sourceDir 字符串')
  }
  if (typeof destinationDir !== 'string' || destinationDir === '') {
    throw new Error('rebuild 需要 destinationDir 字符串')
  }
  const source = resolve(sourceDir)
  const destination = resolve(destinationDir)
  if (source === destination) {
    throw new Error('rebuild 的源目录与目标目录不能相同')
  }
  const relDest = relative(source, destination)
  if (relDest !== '' && !relDest.startsWith('..') && !isAbsolute(relDest)) {
    throw new Error('rebuild 的目标目录不能位于源目录内部')
  }
  if (pathExists(destination)) {
    throw new Error(`rebuild 目标路径已存在，拒绝覆盖：${destination}`)
  }

  const tree = validateTree(source)
  const sanitizedManifest = sanitizeManifest(tree.manifest)
  const parent = dirname(destination)
  mkdirSync(parent, { recursive: true })
  const workspace = mkdtempSync(join(parent, '.npm-publish-artifact-'))
  let committed = false
  try {
    const destinationRoot = workspace
    for (const relativeDir of [...tree.directories].sort(
      (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)
    )) {
      const segments = relativeDir.split('/')
      for (const segment of segments) validateArtifactEntryName(segment)
      const target = join(destinationRoot, ...segments)
      ensureContained(destinationRoot, target, `输出目录 ${relativeDir}`)
      mkdirSync(target)
    }
    for (const file of tree.files) {
      if (file.relativePath === 'package.json') continue
      const target = join(destinationRoot, ...file.relativePath.split('/'))
      ensureContained(destinationRoot, target, `输出文件 ${file.relativePath}`)
      unsafeStat(file.absolute, `源文件 ${file.relativePath}`)
      copyFileSync(file.absolute, target, constants.COPYFILE_EXCL)
    }
    const manifestTarget = join(destinationRoot, 'package.json')
    ensureContained(destinationRoot, manifestTarget, '输出 package.json')
    writeFileSync(
      manifestTarget,
      `${JSON.stringify(sanitizedManifest, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx' }
    )
    if (pathExists(destination)) {
      throw new Error(
        `rebuild 目标路径在重建期间出现，拒绝覆盖：${destination}`
      )
    }
    renameSync(workspace, destination)
    committed = true
  } finally {
    if (!committed) {
      rmSync(workspace, { recursive: true, force: true })
    }
  }
  return {
    destination,
    fileCount: tree.files.length,
  }
}

/**
 * 发布前再次校验清洗后的发布树：白名单结构、无隐藏项/符号链接/非普通文件，
 * 且 package.json 已不含 scripts 与 publishConfig。任何异常都会阻止 npm publish。
 */
export function verifyPublishTree(directory) {
  const tree = validateTree(directory)
  const manifest = tree.manifest
  if (hasOwn(manifest, 'scripts')) {
    throw new Error('发布树 package.json 仍包含 scripts，拒绝发布')
  }
  if (hasOwn(manifest, 'publishConfig')) {
    throw new Error('发布树 package.json 仍包含 publishConfig，拒绝发布')
  }
  return manifest
}

/**
 * 从清洗后的制品清单读取 name/version 并归一化 repository。
 * 名称与版本必须是可安全写入 GITHUB_OUTPUT 的单行字符串；身份是否与目标包一致交由版本守卫判断。
 */
export function extractPackageMetadata(directory) {
  const manifest = verifyPublishTree(directory)
  const { name, version, repository } = manifest
  for (const [label, value] of [
    ['name', name],
    ['version', version],
  ]) {
    if (
      typeof value !== 'string' ||
      value === '' ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new Error(
        `发布清单 ${label} 缺失、不是字符串或包含控制字符：${describe(value)}`
      )
    }
  }
  let normalizedRepository
  try {
    normalizedRepository = normalizeGitHubRepository(repository)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`发布清单 repository 非法：${message}`)
  }
  return { name, version, repository: normalizedRepository }
}

function parseOptions(argv, allowed) {
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!allowed.includes(arg)) {
      throw new Error(
        `未知参数 ${JSON.stringify(arg)}；可用参数：${allowed.join('、')}`
      )
    }
    if (hasOwn(options, arg)) {
      throw new Error(`参数重复：${arg}`)
    }
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`参数 ${arg} 缺少值`)
    }
    options[arg] = value
    index += 1
  }
  return options
}

function requireOption(options, key) {
  if (!hasOwn(options, key)) {
    throw new Error(`缺少必需参数 ${key}`)
  }
  return options[key]
}

function isDirectRun() {
  if (!process.argv[1]) return false
  try {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  } catch {
    return false
  }
}

function runCli(argv, env) {
  const [command, ...rest] = argv
  if (command === 'rebuild') {
    const options = parseOptions(rest, ['--source', '--destination'])
    const result = rebuildArtifact({
      sourceDir: requireOption(options, '--source'),
      destinationDir: requireOption(options, '--destination'),
    })
    return `已按受托白名单重建发布制品：${result.destination}（${result.fileCount} 个文件）\n`
  }
  if (command === 'verify') {
    const options = parseOptions(rest, ['--directory'])
    const directory = requireOption(options, '--directory')
    verifyPublishTree(directory)
    return `发布制品受托校验通过：${resolve(directory)}\n`
  }
  if (command === 'metadata') {
    const options = parseOptions(rest, ['--directory'])
    const directory = requireOption(options, '--directory')
    const metadata = extractPackageMetadata(directory)
    const githubOutput = env.GITHUB_OUTPUT
    if (githubOutput) {
      appendFileSync(
        githubOutput,
        `version=${metadata.version}\nname=${metadata.name}\nrepository=${metadata.repository}\n`,
        'utf8'
      )
    }
    return `已从受托清洗后的制品读取发布元数据：name=${metadata.name} version=${metadata.version} repository=${metadata.repository}\n`
  }
  throw new Error(
    `未知子命令 ${describe(command)}；用法：rebuild --source <raw> --destination <clean> | verify --directory <clean> | metadata --directory <clean>`
  )
}

if (isDirectRun()) {
  try {
    process.stdout.write(runCli(process.argv.slice(2), process.env))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`发布制品处理失败：${message}\n`)
    process.exitCode = 1
  }
}
