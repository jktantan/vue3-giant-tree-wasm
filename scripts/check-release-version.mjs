#!/usr/bin/env node
// 发布版本守卫：只有「已发布的稳定 GitHub Release」且包身份正确的版本才允许发布到 npmjs。
// 零第三方依赖，既可作为 CLI 运行，也导出纯函数 validateRelease 供测试复用。

import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STABLE_VERSION_PATTERN =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/
const STABLE_TAG_PATTERN =
  /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/
const GITHUB_NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/

/** 允许发布到 npmjs 的唯一包名。 */
export const EXPECTED_PACKAGE_NAME = 'vue3-giant-tree-wasm'
/** 允许发布的包源码仓库（归一化后的 GitHub owner/repo，小写）。 */
export const EXPECTED_REPOSITORY = 'jktantan/vue3-giant-tree-wasm'

// 从脚本位置解析仓库根目录：<repo>/scripts/check-release-version.mjs -> <repo>
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function describeValue(value) {
  if (value === undefined) return '缺失（undefined）'
  if (typeof value === 'string') return JSON.stringify(value)
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value)
  }
  return Object.prototype.toString.call(value)
}

function tagFormatReason(tag) {
  if (!tag.startsWith('v')) {
    return `发布 tag "${tag}" 非法：必须以 v 开头，严格格式为 v<major>.<minor>.<patch>`
  }
  const raw = tag.slice(1)
  if (raw.includes('+')) {
    return `发布 tag "${tag}" 非法：不允许携带 +build metadata，只接受严格稳定版 v<major>.<minor>.<patch>`
  }
  if (raw.includes('-')) {
    return `发布 tag "${tag}" 非法：不允许预发布后缀（如 -beta/-rc），只接受严格稳定版 v<major>.<minor>.<patch>`
  }
  if (/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) {
    return `发布 tag "${tag}" 非法：版本号每一段都不能有前导零，只接受严格稳定版 v<major>.<minor>.<patch>`
  }
  return `发布 tag "${tag}" 非法：必须是严格稳定版 v<major>.<minor>.<patch>（三段非负整数，无前导零、后缀或多余字符）`
}

function versionFormatReason(version) {
  if (version === undefined || version === null || version === '') {
    return `package version 缺失或为空（实际为 ${describeValue(version)}）：必须是稳定版 X.Y.Z`
  }
  if (typeof version !== 'string') {
    return `package version 非法（实际为 ${describeValue(version)}）：必须是稳定版 X.Y.Z 字符串`
  }
  return `package version "${version}" 非法：必须是严格稳定版 X.Y.Z（不带 v 前缀，不允许前导零、预发布后缀、+build metadata 或多余字符）`
}

function parseStrictBoolean(fieldName, envName, value) {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error(
    `${fieldName}（环境变量 ${envName}）非法：必须是布尔值或严格字符串 "true"/"false"，实际为 ${describeValue(value)}`
  )
}

function parseGitHubOwnerRepo(owner, repo) {
  if (
    !GITHUB_NAME_PATTERN.test(owner) ||
    !GITHUB_NAME_PATTERN.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    throw new Error(
      `不支持的 GitHub 仓库格式（owner=${describeValue(owner)}, repo=${describeValue(repo)}）`
    )
  }
  return `${owner}/${repo}`.toLowerCase()
}

/**
 * 将 package.json 中常见的 GitHub repository 写法归一化为小写 `owner/repo`。
 * 支持对象 `{ type?: 'git', url }` 与字符串（git+https、https、git、ssh、scp 形式、github: 简写、owner/repo 简写）。
 * 任何非 GitHub 主机、多余路径、查询串、凭据、空白或控制字符都会被拒绝。
 */
export function normalizeGitHubRepository(repository) {
  let raw
  if (typeof repository === 'string') {
    raw = repository
  } else if (
    repository !== null &&
    typeof repository === 'object' &&
    !Array.isArray(repository)
  ) {
    if (repository.type !== undefined && repository.type !== 'git') {
      throw new Error(
        `repository.type 必须是 "git"，实际为 ${describeValue(repository.type)}`
      )
    }
    if (typeof repository.url !== 'string') {
      throw new Error(
        `repository 对象缺少字符串 url（实际为 ${describeValue(repository.url)}）`
      )
    }
    raw = repository.url
  } else {
    throw new Error(
      `repository 缺失或类型非法（实际为 ${describeValue(repository)}）：需要 GitHub 仓库信息`
    )
  }

  if (raw === '' || raw !== raw.trim() || /[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new Error(
      `repository 必须是单个合法 GitHub 地址，不能为空、含空白或控制字符（实际为 ${describeValue(raw)}）`
    )
  }
  if (/[?#]/.test(raw)) {
    throw new Error(`repository 不允许包含查询串或片段：${JSON.stringify(raw)}`)
  }

  const shorthand = /^github:([^/]+)\/([^/]+)$/.exec(raw)
  if (shorthand) {
    const repo = shorthand[2].endsWith('.git')
      ? shorthand[2].slice(0, -4)
      : shorthand[2]
    return parseGitHubOwnerRepo(shorthand[1], repo)
  }
  if (/^github:/i.test(raw)) {
    throw new Error(
      `repository 的 github: 简写非法（应为 github:owner/repo）：${JSON.stringify(raw)}`
    )
  }

  const scp = /^git@github\.com:([^/]+)\/([^/]+)$/.exec(raw)
  if (scp) {
    const repo = scp[2].endsWith('.git') ? scp[2].slice(0, -4) : scp[2]
    return parseGitHubOwnerRepo(scp[1], repo)
  }
  if (/^[^/@:]+@[^/:]+:/.test(raw)) {
    throw new Error(
      `repository 的 SCP 地址只允许 git@github.com:owner/repo(.git)：${JSON.stringify(raw)}`
    )
  }

  const plain = /^([^/:]+)\/([^/]+)$/.exec(raw)
  if (plain && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) {
    const repo = plain[2].endsWith('.git') ? plain[2].slice(0, -4) : plain[2]
    return parseGitHubOwnerRepo(plain[1], repo)
  }

  let candidate = raw
  let kind = 'https'
  if (raw.startsWith('git+')) {
    candidate = raw.slice(4)
    kind = 'git+'
  }
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error(
      `repository 不是可识别的 GitHub 地址：${JSON.stringify(raw)}`
    )
  }
  const protocol = parsed.protocol
  if (protocol !== 'https:' && protocol !== 'ssh:' && protocol !== 'git:') {
    throw new Error(
      `repository 协议不受支持（${protocol}）：只允许 github.com 的 https/ssh/git 地址`
    )
  }
  if (kind === 'git+' && protocol === 'git:') {
    throw new Error(
      `repository 的 git+ 前缀不能用于 git:// 协议：${JSON.stringify(raw)}`
    )
  }
  if (parsed.hostname.toLowerCase() !== 'github.com' || parsed.port !== '') {
    throw new Error(
      `repository 必须指向 github.com（实际主机为 ${JSON.stringify(parsed.hostname)}，端口 ${JSON.stringify(parsed.port)}）`
    )
  }
  if (parsed.password !== '') {
    throw new Error('repository 不允许包含密码凭据')
  }
  if (protocol === 'https:') {
    if (parsed.username !== '') {
      throw new Error('repository 的 https 地址不允许包含用户名')
    }
  } else if (parsed.username !== '' && parsed.username !== 'git') {
    throw new Error(
      `repository 的 SSH/git 用户名只能是 git（实际为 ${JSON.stringify(parsed.username)}）`
    )
  }
  const pathMatch = /^\/([^/]+)\/([^/]+)$/.exec(parsed.pathname)
  if (!pathMatch) {
    throw new Error(
      `repository 路径必须正好是 GitHub 的 /owner/repo（实际路径为 ${JSON.stringify(parsed.pathname)}）`
    )
  }
  const repo = pathMatch[2].endsWith('.git')
    ? pathMatch[2].slice(0, -4)
    : pathMatch[2]
  return parseGitHubOwnerRepo(pathMatch[1], repo)
}

function validatePackageIdentity({ name, repository }) {
  if (name !== EXPECTED_PACKAGE_NAME) {
    throw new Error(
      `发布包身份不一致：package name 必须是 "${EXPECTED_PACKAGE_NAME}"，实际为 ${describeValue(name)}`
    )
  }
  let normalized
  try {
    normalized = normalizeGitHubRepository(repository)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`发布包身份校验失败：repository 非法：${message}`)
  }
  if (normalized !== EXPECTED_REPOSITORY) {
    throw new Error(
      `发布包身份不一致：repository 归一化为 "${normalized}"，期望 "${EXPECTED_REPOSITORY}"`
    )
  }
  return normalized
}

/**
 * 校验一次 GitHub Release 是否允许发布到 npm。
 *
 * @param {{ tag?: unknown, version?: unknown, name?: unknown, repository?: unknown, isDraft?: unknown, isPrerelease?: unknown }} input
 * @returns {{ tag: string, version: string }}
 */
export function validateRelease(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(
      'validateRelease 需要传入包含 tag、version、name、repository、isDraft、isPrerelease 的对象'
    )
  }
  const { tag, version, name, repository, isDraft, isPrerelease } = input

  if (typeof tag !== 'string' || tag === '') {
    throw new Error(
      `RELEASE_TAG 缺失或非法（实际为 ${describeValue(tag)}）：必须提供稳定版 tag v<major>.<minor>.<patch>`
    )
  }
  if (!STABLE_TAG_PATTERN.test(tag)) {
    throw new Error(tagFormatReason(tag))
  }

  if (typeof version !== 'string' || !STABLE_VERSION_PATTERN.test(version)) {
    throw new Error(versionFormatReason(version))
  }
  const tagVersion = tag.slice(1)
  if (version !== tagVersion) {
    throw new Error(
      `版本不一致：发布 tag "${tag}" 去掉前缀 v 后为 "${tagVersion}"，但 package.json version 为 "${version}"；请先同步 package.json version 再创建 tag 与 Release`
    )
  }

  validatePackageIdentity({ name, repository })

  const draft = parseStrictBoolean('isDraft', 'RELEASE_IS_DRAFT', isDraft)
  const prerelease = parseStrictBoolean(
    'isPrerelease',
    'RELEASE_IS_PRERELEASE',
    isPrerelease
  )

  if (draft) {
    throw new Error(
      '拒绝发布：GitHub Release 仍是草稿（isDraft=true），只有已发布的正式 Release 才能发布到 npm'
    )
  }
  if (prerelease) {
    throw new Error(
      '拒绝发布：GitHub Release 标记为预发布（isPrerelease=true），只有稳定正式版才能发布到 npm'
    )
  }

  return { tag, version }
}

function readPackageMetadata() {
  let raw
  try {
    raw = readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8')
  } catch (error) {
    throw new Error(
      `无法读取仓库根目录 package.json：${error instanceof Error ? error.message : String(error)}`
    )
  }
  let pkg
  try {
    pkg = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `仓库根目录 package.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('仓库根目录 package.json 顶层必须是对象')
  }
  return { version: pkg.version, name: pkg.name, repository: pkg.repository }
}

function runCli(env) {
  // 发布 job 通过 PACKAGE_VERSION/PACKAGE_NAME/PACKAGE_REPOSITORY 传入已清洗制品的元数据；
  // 只要显式设置了其中任意一个，三者都必须来自环境变量，避免回退读取不受信任的 package.json。
  const explicitKeys = ['PACKAGE_VERSION', 'PACKAGE_NAME', 'PACKAGE_REPOSITORY']
  const metadata = explicitKeys.some(key => env[key] !== undefined)
    ? {
        version: env.PACKAGE_VERSION,
        name: env.PACKAGE_NAME,
        repository: env.PACKAGE_REPOSITORY,
      }
    : readPackageMetadata()
  const result = validateRelease({
    tag: env.RELEASE_TAG,
    version: metadata.version,
    name: metadata.name,
    repository: metadata.repository,
    isDraft: env.RELEASE_IS_DRAFT,
    isPrerelease: env.RELEASE_IS_PRERELEASE,
  })

  const githubOutput = env.GITHUB_OUTPUT
  if (githubOutput) {
    appendFileSync(githubOutput, `version=${result.version}\n`, 'utf8')
  }
  return result
}

function isDirectRun() {
  if (!process.argv[1]) return false
  try {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  } catch {
    return false
  }
}

if (isDirectRun()) {
  try {
    const result = runCli(process.env)
    process.stdout.write(
      `稳定版本校验通过：release tag ${result.tag} 与 package.json version ${result.version} 一致，发布包 ${EXPECTED_PACKAGE_NAME}（${EXPECTED_REPOSITORY}）身份校验通过，允许发布。\n`
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`发布版本守卫失败：${message}\n`)
    process.exitCode = 1
  }
}
