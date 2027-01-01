# npm 发布指南

本仓库通过 GitHub Actions 工作流 `.github/workflows/publish-npm.yml` 将包发布到 npmjs。**只有已发布的稳定 GitHub Release 才能触发发布**；工作流不会由 `push`、tag push、Pull Request 或手动 `workflow_dispatch` 触发，也不会自动创建 tag、Release 或 npm token。

工作流拆成两个相互隔离的 job：`build` 在没有真实 token、没有 `id-token` 权限的 runner 上完成校验、安装、构建、消费者校验并上传发布制品；`publish` 在全新 runner 上只下载制品，用默认分支上的受托脚本按白名单**重建**干净的发布树（不直接信任上传内容），再执行受托版本/身份守卫，并在最后一步注入 `NPM_TOKEN` 发布。

## 发布原则

- 触发事件只有一个：`release.types: [published]`。保存草稿不会触发；勾选 pre-release 虽会触发事件，但会被守卫拒绝。
- 版本必须是严格稳定版：`package.json` 的 `version` 为 `X.Y.Z`，tag 为 `vX.Y.Z`，两者必须一致。
- 不接受草稿（draft）、预发布（pre-release）、`-beta` / `-rc` 等预发布后缀、`+build` 元数据、前导零、缺段、多余段或非法字符。
- 包身份被受托守卫锁定：包名必须是 `vue3-giant-tree-wasm`，`repository` 必须是 GitHub 仓库 `jktantan/vue3-giant-tree-wasm`。
- `build` job 在安装依赖、构建和校验之前先运行版本守卫；守卫失败会直接终止，不会构建、上传或发布。它只是早期拦截，因为该脚本来自 release tag，且该 job 本来就会构建项目代码。
- 真正紧邻 token 的边界在 `publish` job：它不执行 release tag 或制品中的任何代码，只用**默认分支**上的受托脚本校验并清洗制品。
- 已发布的 npm 版本不可覆盖，同一个 `X.Y.Z` 不能重复发布。

## 一次性准备

### 1. 准备 npmjs token（`NPM_TOKEN`）

工作流使用 `actions/setup-node` 配置 `https://registry.npmjs.org`，并且只在 `publish` job 最后的 `Publish to npmjs` 步骤通过 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` 注入该 token。`build` job 没有任何 secrets，也没有 `id-token: write` 权限；`publish` job 的前置步骤同样拿不到该 token。`--provenance` 使用 `publish` job 的 GitHub OIDC 生成来源证明，但向 registry 认证仍使用这个 token（本工作流未配置 npm Trusted Publishing，因此仍需 `NPM_TOKEN`）。

在 npmjs 账户中创建一个用于 CI 发布的 **Granular Access Token**，并且只授权本包：

1. 进入 npmjs 的 **Access Tokens** 页面，选择 **Generate New Token → Granular Access Token**。
2. 只授予对包 `vue3-giant-tree-wasm` 的 **Read and write** 权限（发布需要写权限）；遵循最小权限原则，不要授予其他包、组织或其他账户权限。
3. **2FA 配置**：如果 npm 账户对发布/写操作启用了两步验证（2FA），CI 环境无法交互输入 OTP，必须按账户当前要求为该 token 配置 **bypass 2FA**（在 token 设置中启用绕过交互式 2FA 的选项）——否则发布时会因需要一次性密码（常见报错 `EOTP`、`403` 要求 OTP）而失败。若页面没有该选项，请先在 npm 账户安全设置中按 npm 当前要求启用允许 granular token 绕过 2FA 的配置，再重新生成 token。npm 可能调整页面文案与选项，请以账户当前实际显示为准。
4. 不要使用账户级、可访问其他包的 Automation/Classic token 或其他全量 token；本指南只允许仅授权 `vue3-giant-tree-wasm` 的 Granular Access Token。
5. 设置合理的有效期，妥善保存 token 值（只显示一次），不要写入仓库、脚本或日志。

> `--provenance` 依赖 GitHub OIDC 生成来源证明（provenance）：仓库需为公开仓库，`package.json` 的 `repository` 字段需与 GitHub 仓库一致；只有 `publish` job 申请了 `id-token: write`，不需要也不应该使用 PAT 代替。

### 2. 配置 GitHub 仓库 Secret

进入 GitHub 仓库 **Settings → Secrets and variables → Actions → New repository secret**：

- Name：`NPM_TOKEN`
- Secret：上一步创建的 npm Granular Access Token 原文（不要加引号或 `.npmrc` 语法）

不需要创建 Environment secret，也不要把 token 写进 workflow 文件。工作流不设置顶层或 job 级 `env`，也不在 job 级注入 token；仅在 `publish` job 最后的 `Publish to npmjs` 步骤把 `secrets.NPM_TOKEN` 注入为 `NODE_AUTH_TOKEN`。更新或轮换 token 后，重新保存这个 secret 即可。

### 3. 确认版本号、tag 与包身份规则

- `package.json` 的 `version`：`X.Y.Z`，不带 `v` 前缀，例如 `0.3.1`。
- GitHub tag：`vX.Y.Z`，与 `package.json` 版本严格一致，例如 `v0.3.1`。
- `package.json` 的 `name` 必须精确为 `vue3-giant-tree-wasm`。
- `package.json` 的 `repository` 必须指向 GitHub 仓库 `jktantan/vue3-giant-tree-wasm`（支持对象 `{ "type": "git", "url": "git+https://github.com/jktantan/vue3-giant-tree-wasm.git" }`、`owner/repo`、git/HTTPS/SSH 等合法 GitHub 写法；守卫会归一化为小写 `jktantan/vue3-giant-tree-wasm` 后比较，非 GitHub 地址、其他 owner/repo、缺失或畸形值一律拒绝）。
- 需要升级版本时同步检查 `pnpm-lock.yaml`（必须随发布 tag 提交，工作流使用 `pnpm install --frozen-lockfile`）。

## 发布步骤

以下 `X.Y.Z` 替换为本次要发布的稳定版本号（示例为 `0.3.1`）。

### 步骤 1：更新 `package.json` 版本并提交

1. 将 `package.json` 的 `"version"` 更新为新的稳定版本 `X.Y.Z`（例如 `"0.3.1"`），不能用预发布版本或 build metadata。
2. 确认该版本尚未发布过（见下文「同版本不可重复发布」）。
3. 按常规流程提交并推送到默认分支 `main`：

   ```bash
   git add package.json
   git commit -m "chore: release vX.Y.Z"
   git push origin main
   ```

4. 确认 `.github/workflows/publish-npm.yml`、`.github/dependabot.yml`、`scripts/check-release-version.mjs` 与 `scripts/npm-publish-artifact.mjs` 已经在默认分支 `main` 上（GitHub 的 `release` 事件只会运行默认分支上的工作流文件，发布 job 也从默认分支取得受托脚本）。

### 步骤 2：创建并推送匹配的 tag

tag 必须指向包含上述 `package.json` 版本、工作流与守卫脚本的提交：

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

只推送 tag 不会触发发布——必须再创建并发布 GitHub Release。

### 步骤 3：创建正式 GitHub Release

1. 打开仓库 **Releases → Draft a new release**。
2. **Choose a tag** 选择刚推送的 `vX.Y.Z`（或选择创建该 tag）。
3. 填写标题与发布说明。
4. **不要勾选 "Set as a pre-release"**（否则守卫会因 `isPrerelease=true` 拒绝发布）。
5. 点击 **Publish release**。不要只点 **Save draft**——保存草稿不会触发 `published` 事件。

发布成功后，`release.published` 事件会触发 **Publish to npm** 工作流。仅当 Release 是已发布状态且未标记为 pre-release，并且 tag 为匹配 `package.json` 的严格稳定版、制品清单的包名与仓库身份均正确时，才会真正执行 npm 发布。

### 可选：本地预检

不需要联网或发布即可检查版本守卫：

```bash
RELEASE_TAG=v0.3.1 RELEASE_IS_DRAFT=false RELEASE_IS_PRERELEASE=false node scripts/check-release-version.mjs
```

守卫默认从脚本相对仓库根的 `package.json` 读取 `version`、`name`、`repository`。也可以用 `PACKAGE_VERSION`、`PACKAGE_NAME`、`PACKAGE_REPOSITORY` 显式传入：必须三个一起提供，缺一或任一不匹配都会失败。成功时退出码为 0 并输出校验通过信息；若设置了 `GITHUB_OUTPUT`，还会追加一行 `version=X.Y.Z`。

## 工作流做了什么

`.github/workflows/publish-npm.yml` 的关键配置：

| 项目 | 配置 |
| --- | --- |
| 触发 | `on.release.types: [published]`，无其他触发入口 |
| 权限 | 顶层 `permissions: {}`（默认拒绝）；`build` job 仅 `contents: read`；`publish` job 仅 `contents: read` 与 `id-token: write` |
| 并发 | `concurrency.group: npm-publish-${{ github.event.release.tag_name }}`，`cancel-in-progress: false`，按 Release tag 串行化且不取消进行中的发布 |
| Actions 版本 | `actions/checkout`、`pnpm/action-setup`、`actions/setup-node`、`actions/upload-artifact`、`actions/download-artifact` 均固定到经核验的完整 commit SHA（见「Actions 固定与更新」） |

### `build` job：无 token 的校验、构建与打包

`build` job 只授予 `contents: read`，不注入任何 secret，也没有 `id-token: write`；步骤按顺序执行：

1. **Checkout release tag**：`actions/checkout`（`v5.1.0`，固定 SHA），`ref` 为 `refs/tags/${{ github.event.release.tag_name }}`，`persist-credentials: false`，构建的是 Release 对应的 tag 提交。这里显式写出 `refs/tags/` 命名空间而非裸 tag 名：如果仓库同时存在同名分支（例如分支 `v0.3.1` 指向不同提交），Git 的裸短引用可能产生歧义，而完整的 `refs/tags/vX.Y.Z` 只会解析到 Release tag。
2. **Setup pnpm**：`pnpm/action-setup`（`v5.0.0`，固定 SHA），版本 `9`。
3. **Setup Node.js**：`actions/setup-node`（`v5.0.0`，固定 SHA），Node `20`，`registry-url: https://registry.npmjs.org`，开启 `pnpm` 缓存。
4. **Validate stable release version**：运行 tag 内的 `node scripts/check-release-version.mjs`，环境变量为 `RELEASE_TAG`、`RELEASE_IS_DRAFT`、`RELEASE_IS_PRERELEASE`（均取自当前 Release，且只通过 `env` 传入，不拼入 `run` 脚本）。这是安装、构建、上传之前的硬门槛，步骤没有 `continue-on-error` 或条件绕过，脚本以非零退出码失败时后续步骤不会执行。守卫拒绝以下情况：
   - `RELEASE_IS_DRAFT=true`（Release 仍是草稿）；
   - `RELEASE_IS_PRERELEASE=true`（Release 标记为预发布）；
   - tag 不是严格稳定版 `v<major>.<minor>.<patch>`：缺少 `v`、前导零（如 `v0.04.0`）、缺段（`v0.4`）、多余段（`v0.4.0.1`）、预发布后缀（`v0.4.0-beta.1`、`v0.4.0-rc.1`）、build metadata（`v0.4.0+build.1`）、空格或非法字符等；
   - `package.json` 的 `version` 与 tag 去掉前缀 `v` 后不一致，或版本本身不是严格 `X.Y.Z`；
   - `name` 不是 `vue3-giant-tree-wasm`，或 `repository` 缺失、非法、归一化后不是 `jktantan/vue3-giant-tree-wasm`；
   - 环境变量缺失，或 `RELEASE_IS_DRAFT` / `RELEASE_IS_PRERELEASE` 不是布尔值或严格字符串 `"true"` / `"false"`（`TRUE`、`1`、`yes`、空串等一律非法）。
5. **Install dependencies**：`pnpm install --frozen-lockfile`。
6. **Build release WASM**：`pnpm asbuild:release`。`build/` 与 `dist/` 在 `.gitignore` 中不入库，必须先构建 release WASM，供后续库构建使用。
7. **Build library**：`pnpm lib:build`（Vite 库构建），生成 `dist/` 与 `scss/`。该步骤以及依赖代码可能加载 Vite 配置、插件与依赖，因此放在**没有真实 token** 的 `build` job 中完成。
8. **Verify npm consumer**：`pnpm verify:consumer`。脚本会 `npm pack`，并在**仓库根目录下的 `.verify-consumer/app`**（即工作树内 `repoRoot/.verify-consumer/app`）执行 `npm install` 与构建；该目录已被 `.gitignore` 忽略，不会进入版本控制，也不会进入 npm tarball。安装过程可能运行依赖的安装脚本，因此同样放在**没有真实 token** 的 `build` job 中完成。
9. **Stage npm package files**：只把实际随 npm 包发布的文件复制到 `release-artifact/`：`package.json`、`README.md`、`LICENSE`、`dist/`、`scss/`。
   - 真正随包上传的内容：`dist/` 与 `scss/`（见 `package.json` 的 `files` 字段），以及 npm 固定包含的元数据/说明文件 `package.json`、`README.md`、`LICENSE`（入口 `main` 指向 `dist/` 内的文件）。`publish` job 会在受托重建的发布树副本中移除 `scripts` 与 `publishConfig`，因此最终发布到 npm 的 `package.json` 不含这两个字段（仓库中的 `package.json` 不受影响）。
   - `build/` 仅是本地/构建阶段的中间产物，**不进入发布制品，也不随 npm tarball 上传**；`.verify-consumer/`、`node_modules/` 等同样不上传。
10. **Upload npm package artifact**：`actions/upload-artifact`（`v5.0.0`，固定 SHA）上传 `release-artifact/`，制品名 `npm-package`，`if-no-files-found: error`，保留 1 天。该制品只被视为不可信的原始输入，不能直接用于发布。

### `publish` job：全新 runner 上的受托清洗、守卫与发布

`publish` job 声明 `needs: build`，只有 `build` 成功后才在**全新 runner** 上运行；它只授予 `contents: read`（读取默认分支的受托脚本）与 `id-token: write`（provenance），不安装依赖、不运行 `pnpm install` / `pnpm lib:build` / `pnpm verify:consumer`，也不执行构建制品或 release tag 中的任何项目脚本或生命周期脚本。

1. **Checkout trusted scripts**：`actions/checkout`（`v5.1.0`，固定 SHA）从**默认分支**（`${{ github.event.repository.default_branch }}`）稀疏检出到 `trusted/`，`sparse-checkout` 为 `scripts/`，会检出默认分支 `scripts/` 下所有已跟踪文件（均来自受信任的默认分支）；本工作流只执行其中受托的 `scripts/check-release-version.mjs` 与 `scripts/npm-publish-artifact.mjs`。`persist-credentials: false`，不 checkout release tag，也不执行下载制品中的代码。
2. **Setup Node.js**：`actions/setup-node`（`v5.0.0`，固定 SHA），Node `20`、`registry-url: https://registry.npmjs.org`；发布 job 不需要 pnpm，也不启用 pnpm 缓存。该固定 SHA 的 Action 在 runner 临时目录生成受信任的用户级 `.npmrc`（`${{ runner.temp }}/.npmrc`）。
3. **Download npm package artifact**：`actions/download-artifact`（`v5.0.0`，固定 SHA）只下载本次工作流运行的 `npm-package` 制品，解压到 `package/`。此目录内容可能受无 token 的构建阶段影响，按不可信输入处理；不能依赖 upload-artifact 对隐藏文件的过滤来保证安全。
4. **Rebuild trusted npm publish tree**：运行默认分支检出的 `node trusted/scripts/npm-publish-artifact.mjs rebuild --source package --destination publish-package`，由受托脚本按白名单从零**重建** `publish-package/`，而不是原地信任 `package/`：
   - 顶层只允许普通文件 `package.json`、`README.md`、`LICENSE`，以及真实目录 `dist/`、`scss/`；`dist/`、`scss/` 内只允许递归的普通文件和目录。
   - 根或任意子目录的隐藏条目（例如 `.npmrc`、`.git`、`.npmignore`）、符号链接/目录联接、非普通文件、未允许的额外条目、缺失的必需条目、路径穿越/非法条目名（含分隔符、冒号、控制字符）、大小写冲突或重复条目，都会使重建步骤直接失败并终止 job，不会生成发布树，也不会进入带 token 的发布步骤。
   - `package.json` 只作为 JSON 数据读取，不执行其中内容；受托脚本写入新清单时移除 `scripts` 与 `publishConfig` 字段。其余允许文件以独占创建方式复制到全新的临时目录，成功后再原子重命名为 `publish-package/`；失败时清理临时目录且不会留下可发布目标。原始 `package/` 不被修改。
5. **Read package metadata from sanitized artifact**：运行 `node trusted/scripts/npm-publish-artifact.mjs metadata --directory publish-package`。脚本再次校验发布树白名单、无隐藏项/符号链接，并确认清单已无 `scripts` 与 `publishConfig`；随后只读取安全的单行 `name`、`version` 并归一化 `repository` 为 `owner/repo`，写入步骤输出 `version`、`name`、`repository`（也支持写入 `GITHUB_OUTPUT` 供后续步骤使用）。不执行任何项目代码。
6. **Validate stable release version and package identity**：运行默认分支检出的 `node trusted/scripts/check-release-version.mjs`，除当前 Release 的 `RELEASE_TAG`、`RELEASE_IS_DRAFT`、`RELEASE_IS_PRERELEASE` 外，还通过步骤输出传入 `PACKAGE_VERSION`、`PACKAGE_NAME`、`PACKAGE_REPOSITORY`。守卫重新校验 draft / prerelease 标记、严格稳定 tag、tag 与清洗后制品版本一致，并验证包名精确为 `vue3-giant-tree-wasm`、`repository` 归一化为 `jktantan/vue3-giant-tree-wasm`；版本号正确但包名或仓库身份被篡改、缺失同样会被拒绝，失败会终止 job，不会进入发布步骤。
7. **Publish to npmjs**：仅此步骤注入 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`，并设置 `NPM_CONFIG_USERCONFIG: ${{ runner.temp }}/.npmrc`，工作目录为 `publish-package/`，依次执行：

   ```bash
   node ../trusted/scripts/npm-publish-artifact.mjs verify --directory . && npm publish --registry=https://registry.npmjs.org/ --userconfig "$NPM_CONFIG_USERCONFIG" --provenance --access public --ignore-scripts
   ```

   - 命令先用受托脚本 `verify` 再次校验整个发布树：只允许白名单条目、无隐藏项/符号链接/非普通文件，且 `package.json` 不含 `scripts` 与 `publishConfig`。`&&` 保证校验非零退出时**绝不会调用 `npm`**。
   - `--registry=https://registry.npmjs.org/` 显式指定 npmjs registry；`--userconfig "$NPM_CONFIG_USERCONFIG"` 指向 runner 临时目录中由固定 SHA 的 `setup-node` 生成、由工作流控制的可信用户级配置。制品内不允许存在 `.npmrc`（存在会在 rebuild/verify 失败），且清单中的 `publishConfig` 已被移除，因此 npm 不会从制品读取 registry、认证配置或执行 `${...}` 环境变量插值。
   - `--provenance` 使用 `publish` job 的 `id-token: write` 生成来源证明；`--access public` 显式公开发布。
   - `scripts` 已由受托步骤从发布树清单移除（因此 `prepublishOnly: npm run lib:build && npm run verify:consumer` 以及任何其他生命周期脚本都不会在这里执行）；`--ignore-scripts` 进一步禁止剩余脚本。构建与消费者校验已经在无 token 的 `build` job 完成，发布步骤只上传 `publish-package/` 中已构建好、经白名单重建与校验的发布制品。

## 安全边界与设计原因

仅把 `lib:build` / `verify:consumer` 放到同一 job 的无 token 前置步骤并不够：这些步骤会执行 pnpm 安装脚本、Vite 配置/插件、仓库脚本和消费者 `npm install`，其中的不可信代码可以写入 runner 自动提供的 `GITHUB_PATH` / `GITHUB_ENV` 文件或改动 runner 持久化文件，从而影响同一 runner 上后续注入真实 `NODE_AUTH_TOKEN` 的发布步骤（例如前置一个伪造的 `npm`）。因此：

- `build` job 完全拿不到 `NPM_TOKEN`，也没有 `id-token: write`；所有安装、构建、消费者校验和打包都在这里完成，然后通过固定 SHA 的 upload-artifact 上传制品。
- `publish` job 使用全新 runner，不安装依赖、不构建、不校验消费者、不执行 release tag 或构建制品中的代码/生命周期脚本；它只下载同一次工作流运行的 `npm-package` 制品，由默认分支受托脚本按白名单重建发布树并移除 `scripts` / `publishConfig`，再把清洗后的元数据交给默认分支的受托守卫校验版本与包身份，最后一步才接收真实 `NPM_TOKEN`。
- build 的 checkout 必须使用 `refs/tags/${{ github.event.release.tag_name }}`：GitHub Release 的 tag 名与分支名可以相同，裸短引用在 Git 中存在歧义，完整 `refs/tags/` 命名空间确保构建的始终是 Release 指向的 tag 提交。
- 不能只靠上传工具的过滤或 `--ignore-scripts`：npm 10 即使带 `--ignore-scripts`，仍会执行根 `package.json` 的 `prepare`（工作流契约测试用离线 fixture 验证了这一点）；制品中的 `.npmrc` 也会被真实 npm 读取并可能覆盖受信任配置（测试用真实 `npm config` 探针验证）。因此必须由受托脚本在全新 runner 上重建白名单发布树、拒绝 `.npmrc`/隐藏项等，并在调用 npm 前再次 `verify`。仓库 `package.json` 中的 `prepublishOnly` 保留给本地手动 `npm publish` 使用；CI 发布的最终包清单不含 `scripts` 与 `publishConfig`。`tests/release-version.test.ts` 的契约断言、真实 git/npm 探针、假 npm 门禁测试与离线 `npm publish --dry-run` 对照测试会检查这些边界；如果将来要调整包清单字段或权限隔离，请同步更新这些测试。

## Actions 固定与更新

工作流中的第三方 Actions 固定到完整 commit SHA，并在行尾注释对应版本，避免可变 tag 被篡改影响发布流程：

| Action | 版本 | Commit SHA |
| --- | --- | --- |
| `actions/checkout` | `v5.1.0` | `fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09` |
| `pnpm/action-setup` | `v5.0.0` | `fc06bc1257f339d1d5d8b3a19a8cae5388b55320` |
| `actions/setup-node` | `v5.0.0` | `a0853c24544627f65ddf259abe73b1d18a591444` |
| `actions/upload-artifact` | `v5.0.0` | `330a01c490aca151604b8cf639adc76d48f6c5d4` |
| `actions/download-artifact` | `v5.0.0` | `634f93cb2916e3fdff6788551b99b062d0335ce0` |

`.github/dependabot.yml` 已为 `github-actions` 配置每周检查；Dependabot 会提交升级 PR，更新 SHA 与版本注释。合并前请核对上游 tag/Release 与 SHA 的确切对应关系，并确认新版本仍兼容本工作流使用的输入参数。不要手工改回可变 tag。

## 同版本不可重复发布

- npm registry 不允许覆盖已发布的 `X.Y.Z`。即使删除 GitHub Release 或 tag，甚至尝试 unpublish（npm 对取消发布有严格限制），也不能把同一个版本号再次发布。
- 工作流不会自动递增版本，发布前请确认目标版本在 npm 上不存在：

  ```bash
  npm view vue3-giant-tree-wasm version versions --json
  ```

- 已发布过 `X.Y.Z` 后需要再发版：把 `package.json` 升到新的稳定版本（例如 `X.Y.(Z+1)`），重新提交、打新的 `vX.Y.(Z+1)` tag，并为新版本创建正式 Release。删除 Release 重发同一个 tag 不会成功。
- 如果只是想重跑失败任务：仅当上一次运行确实没有把版本发布到 npm 时，才可在 Actions 中 **Re-run jobs**；若 registry 已存在该版本，请改用新版本发布。若制品已超过保留期或 `build` job 也需重跑，请重新运行整个工作流。

## 失败排查

在 GitHub **Actions → Publish to npm** 中查看最新运行。工作流有 `build` 与 `publish` 两个 job，先看哪一个 job 失败。

| 现象 / 报错 | 原因与处理 |
| --- | --- |
| `build` job 的版本守卫步骤失败，后续步骤未运行 | 按 stderr 的明确原因修复：Release 还是 draft 时请正式发布；勾选了 pre-release 时取消勾选并创建/发布正式 Release；tag 不是严格 `vX.Y.Z` 时修正 `package.json` 后重新打合法 tag；tag 与 `package.json` 不一致时同步版本、重新提交并重建 tag/Release；包名或 `repository` 不是锁定的 `vue3-giant-tree-wasm` / `jktantan/vue3-giant-tree-wasm` 时修正 `package.json` 身份；环境变量缺失或标记非严格布尔值通常说明事件数据异常。不要绕过或删除守卫步骤。 |
| `publish` job 的 Rebuild 或 Metadata 步骤失败（stderr 以「发布制品处理失败」开头） | 下载制品未通过受托白名单重建/校验：可能包含 `.npmrc` 或其他隐藏项、符号链接/目录联接、非普通文件、未允许的额外文件（例如 `build/`、`.verify-consumer/`、`node_modules/`）、缺失的必需文件，或包名/版本字段不可安全输出。**不要**绕过重建、手工向 `publish-package/` 添加文件或绕过 `verify`；重新运行整个工作流让 `build` 重新产生干净制品。若 `build` 阶段有意新增了随包文件，必须同步修改受托白名单脚本、工作流与测试并经过审查。 |
| `publish` job 的版本/身份守卫步骤失败 | 默认分支上的受托脚本拒绝了当前 Release 或清洗后制品：确认 Release 未勾选 pre-release、tag 与制品内 `package.json` 的 `version` 一致、清洗后清单的 `name` 精确为 `vue3-giant-tree-wasm`、`repository` 归一化为 `jktantan/vue3-giant-tree-wasm`。即使版本号仍为 `0.3.1`，包名或仓库被篡改/缺失也会失败。修复后重新运行工作流；不要跳过守卫或手工注入 token 绕过。 |
| 发布 Release 后工作流完全没有运行 | 确认点的是 **Publish release** 而不是 **Save draft**；确认 `.github/workflows/publish-npm.yml`、`scripts/check-release-version.mjs`、`scripts/npm-publish-artifact.mjs` 已合入默认分支 `main`；到 Actions 页面确认工作流是否被仓库设置禁用。仅推送 tag 不会触发。 |
| `publish` job 没有启动或被跳过 | 它声明了 `needs: build`，`build` job 失败时不会运行。先修复 `build` job 的失败并重新运行工作流。 |
| `ENEEDAUTH`、`E401`、`401 Unauthorized`（仅 `publish` job 的 Publish 步骤） | 仓库 secret `NPM_TOKEN` 缺失、名称拼写不对、token 已过期或已撤销。在 npm 重新生成仅授权本包的 Granular Access Token 并更新仓库 secret。重点检查是否只在 `Publish to npmjs` 步骤注入 token，不要把 secret 加到 job/顶层 env，也不要添加到 `build` job。 |
| `EOTP`、`403` 提示需要一次性密码 / 2FA | token 没有配置绕过交互式 2FA。按 npm 账户当前要求重新创建启用 **bypass 2FA** 的 Granular Access Token（仅授权 `vue3-giant-tree-wasm`），并更新 `NPM_TOKEN`；不要改用账户级 Automation token。 |
| `E403` / `403 Forbidden`（非 2FA 原因） | token 缺少对 `vue3-giant-tree-wasm` 的发布/写权限，或登录账户不是该包维护者、包已被他人/组织占用。检查 token 的包权限、过期时间与 npm 账户对包的所有权。 |
| `403` 提示不能覆盖已发布版本（`cannot publish over the previously published versions`） | 该版本号已存在于 npm。必须提升到新的稳定版本 `X.Y.Z`，重新提交、打新 tag、创建新 Release。 |
| provenance 相关报错（`publish` job） | 确认仓库为公开仓库、`publish` job 保留了 `id-token: write` 与 `--provenance`、`package.json` 的 `repository` 指向 `jktantan/vue3-giant-tree-wasm`，且没有被自定义 registry 覆盖。注意 provenance 的来源证明不替代 npm 认证，`NPM_TOKEN` 仍需有效。 |
| `pnpm install --frozen-lockfile` 失败（`build` job） | lockfile 与 `package.json` 不一致，或发布 tag 未包含 `pnpm-lock.yaml`。在 `main` 上修复并提交 lockfile；若 tag 已发布，需要提升版本后重新打 tag 和 Release。 |
| `asbuild:release` 失败（`build` job） | release WASM 构建失败（AssemblyScript 编译错误、依赖缺失等）。先在本地复现 `pnpm install --frozen-lockfile && pnpm asbuild:release`；修复后若版本号尚未发布，可提交修复并重新打 tag/发布 Release；若 npm 已有该版本，则提升版本发新版。 |
| `lib:build` 或 `verify:consumer` 失败（`build` job） | 库构建或消费者校验失败，全程不需要 token，也不会发布到 npm。在本地按工作流顺序复现：`pnpm install --frozen-lockfile && pnpm asbuild:release && pnpm lib:build && pnpm verify:consumer`。`verify:consumer` 的 `npm install` 在仓库根目录下的 `.verify-consumer/app` 执行（该目录已在 `.gitignore` 中）；排查后可删除本地 `.verify-consumer/` 目录再重试。修复后若版本号尚未发布，可提交修复并移动 tag/重新发布 Release；若 npm 已有该版本，则提升版本发新版。 |
| Stage 或 Upload artifact 步骤失败（`build` job） | `Stage npm package files` 需要 `package.json`、`README.md`、`LICENSE`、`dist/`、`scss/` 全部存在；`Upload npm package artifact` 使用 `if-no-files-found: error`，缺失文件会直接失败，避免不带完整发布产物进入发布阶段。本地复现构建与暂存后检查 `release-artifact/`（应只有 `package.json`、`README.md`、`LICENSE`、`dist/`、`scss/`，不含 `build/` 或 `.verify-consumer/`）。 |
| Download artifact 失败或找不到 `npm-package`（`publish` job） | 制品由同一次运行的 `build` job 上传，保留 1 天；确认 `build` job 已成功且运行未被重跑成仅执行 `publish` 的缺失制品状态。必要时重新运行整个工作流，不要手工放置制品或绕过下载步骤。 |
| Publish 步骤报缺少 `dist` / 文件不存在 | 发布 job 只发布 `publish-package/` 中经受托重建的制品，带 `--ignore-scripts`，不会自动重跑构建；发布前会从发布树清单移除 `scripts` 与 `publishConfig`，所以最终 tarball 的清单中没有这两个字段属于预期。确认 `build` job 的 `asbuild:release`、`lib:build`、`verify:consumer`、Stage 与 Upload artifact 全部成功，且重建后的 `publish-package/` 包含 `package.json`、`dist/`、`scss/`、`README.md`、`LICENSE`。 |

若日志显示发布步骤已经成功但工作流因其他原因失败，先执行 `npm view vue3-giant-tree-wasm versions` 确认 registry 状态；同一个版本不可重复发布，不要反复重试同一个版本。
