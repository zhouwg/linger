## Overview

Kan-Agent: The native agent subsystem of Kan-Linux, powered by local AI community.

It autonomously builds, deploys, audits, rolls back and troubleshooting system components, replacing traditional package managers and app stores in traditional Linux distributions.

2026 marks a turning point: local AI is widely accepted, consumer hardware and local inference stacks are mature. Kan-Agent cuts out the centralized binary distribution middleman, pulling source code directly from upstream repositories. Auditing, patching, building and deployment all happen locally, an analogy similar to Dell’s direct‑sale model.

A core feature of **Kan-Linux is the absence of traditional package managers (apt, dnf, pacman, ...)**. Kan-Agent is an agent-first system orchestrator.
No conventional package manager required. Local inference, reproducible builds, fine-grained permission control, safe rollback.


## Description

#### Introducing Kan-Agent 1.0

[Kan-Agent](https://github.com/kan-linux/kan-agent/tree/kan-agent-v1) 1.0 is our **self-made**(based on [Pi](https://github.com/earendil-works/pi) + [llama.cpp](https://github.com/ggml-org/llama.cpp)), **fully local AI** and native agent subsystem of Kan-Linux. We hope it brings something revolutionary to the traditional Linux community, and we are glad to see it can work across all Linux desktop distros (such as Debian, Gentoo, SUSE Linux, Ubuntu, Fedora, CachyOS, Arch Linux, Pop!_OS, Omarchy Linux).

#### Introducing Kan-Agent 2.0

[Kan-Agent](https://github.com/kan-linux/kan-agent/tree/kan-agent-v2) 2.0 (based on [linger](https://github.com/simplexai-labs/linger) + [llama.cpp](https://github.com/ggml-org/llama.cpp))) is **local-first** AI and native agent subsystem for Kan-Linux, **built on top of [linger](https://heylinger.com/) with [extensive customizations](https://github.com/kan-linux/kan-agent/tree/linger-for-kanlinux)**. **The binary built from [this branch](https://github.com/kan-linux/kan-agent/tree/linger-for-kanlinux) is distributed within the Kan-Linux OS**(Please refer to the copyright notices included in the image). We hope it brings something revolutionary to the traditional Linux community, and we are pleased that it can work across all Linux desktop distros (such as Debian, Gentoo, SUSE Linux, Ubuntu, Fedora, CachyOS, Arch Linux, Pop!_OS, Omarchy Linux). Linger-for-KanLinux 1.0 was released on Dec 12, 2026, alongside Kan-Linux v0.3.6.

#### Introducing Kan-Agent 3.0

[Kan-Agent](https://github.com/kan-linux/kan-agent) 3.0(based on [linger](https://github.com/simplexai-labs/linger) + [llama.cpp](https://github.com/ggml-org/llama.cpp)) is **local-first** AI and native agent subsystem of Kan-Linux, we will deeply integrate linger-for-kanlinux with OS kernel and internal components,  **The binary is exclusively distributed within the Kan-Linux OS**, Kan-Agent 3.0 will be released on Dec 12, 2026,  alongside Kan-Linux v0.8.8.


#### Docs

| Document                              | Link                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Kan-Agent High Level Design (Chinese) | [HIGH_LEVEL_DESIGN.zh-CN.md](docs/HIGH_LEVEL_DESIGN.zh-CN.md)                                                                         |
| Kan-Agent High Level Design (English) | [HIGH_LEVEL_DESIGN.md](docs/HIGH_LEVEL_DESIGN.md)                                                                                     |
| Kan-Agent Tool Schema                 | [TOOL_SCHEMA.json](docs/TOOL_SCHEMA.json)                                                                                             |
| Binary install without root (Chinese) | [0006-a-narrow-root-helper-places-installed-components.zh-CN.md](docs/0006-a-narrow-root-helper-places-installed-components.zh-CN.md) |
| Binary install without root (English) | [0006-a-narrow-root-helper-places-installed-components.md](docs/0006-a-narrow-root-helper-places-installed-components.md)             |
| LINGER_INTEGRATION_0.3.5 (Chinese)    | [LINGER_INTEGRATION_0.3.5.zh-CN.md](docs/LINGER_INTEGRATION_0.3.5.zh-CN.md)                                                           |
| LINGER_INTEGRATION_0.3.5 (English)    | [LINGER_INTEGRATION_0.3.5.md](docs/LINGER_INTEGRATION_0.3.5.md)                                                                       |

## Build from source

从Kan-Linux v0.3.6发布后, 团队成员可以下载Kan-Agent代码, 在kan-linux v0.3.6中本地编译,运行,测试,改进Kan-Agent.

基于Linger定制开发的Kan-Agent是Kan-Linux最核心的功能之一, 区别于市面上所有的Linux发行版. 我们已经得到上游许可, 可以随意裁减&定制, 并可以独立创建自己的分支进行定制开发, 在没有购买商业license之前, 只需要在镜像中保持上游品牌与logo.


从Kan-Linux v0.8.8发布后, OS内置了llama.cpp, 不再需要像以前那样先单独构建llama.cpp, 直接参考如下流程在本地编译,运行,测试,改进Kan-Agent.

Kan-Agent 构建分两层: 
- `build` 产出开发树 `out/linger/` 与 Computer release,
- `package`再把它们组装成可搬运的发行树 `out/package/Linger-<version>-for-kanlinux/`。这一步生成的稳定发布包最终会直接用于OS镜像生成。
Kan-Agent 的工具在 `apps/computer/tools/kan-agent/`,经 Computer release 进入运行时,所以每次改完代码要重新 `build` + `package`,再启动发行树才看得到效果。

```
git clone -b kan-agent git@github.com:kan-linux/kan-agent

cd kan-agent

./scripts/build.sh preflight    (检查宿主依赖: Node, pnpm, Go, PostgreSQL 17+pgvector)

./scripts/build.sh build        (构建: preflight + pnpm install + 编译 + Computer release + out/linger/)

./scripts/build.sh package      (生成发布包 out/package/Linger-<version>-for-kanlinux 及其 tarball)
```

然后进发布包测试新的Kan-Agent(这里的路径名以及二进制名依然是linger, 是为了遵照与上游的约定, 在发布包中保持上游品牌与logo):

```
cd out/package/Linger-<version>-for-kanlinux

./cleanup.sh

./deploy.sh --database-url postgres://simplexai:simplexai@localhost:5432/simplexai_dev?sslmode=disable

./linger
```

`./cleanup.sh` 清掉本机 `$HOME` 下的 Linger 状态(含 `~/.local/pgsql`),让接下来的`deploy.sh` 从一台干净系统该有的状态开始。

`./deploy.sh` 写 `config/linger.env` 并准备好它指向的 PostgreSQL;文件已存在则保留,删掉才会重写。linger-stack.sh` 只认 `config/linger.env` 里的 `TEAMHUB_DATABASE_URL`,所以`deploy.sh` 要先跑一次。

`./linger` 拉起`linger-launcher.sh` 与桌面 GUI,关掉 GUI 即收工(内部跑 `linger-stop.sh`)。


#### Branches

- linger-for-kanlinux
  https://github.com/kan-linux/kan-agent/tree/linger-for-kanlinux, browser path, deprecated

- initial
  [https://github.com/kan-linux/kan-agent/tree/initial](https://github.com/kan-linux/kan-agent/tree/initial), the initial branch, deprecated

- kan-agent-v1

  https://github.com/kan-linux/kan-agent/tree/kan-agent-v1, kan-agent-v1(based on [Pi](https://github.com/earendil-works/pi) + llama.cpp), the original kan-agent branch, deprecated

- kan-agent-v2

  https://github.com/kan-linux/kan-agent/tree/kan-agent-v2, kan-agent-v2(based on [linger](https://github.com/simplexai-labs/linger) + llama.cpp), integrate kan-agent to linger, browser path, deprecated

- main

  https://github.com/kan-linux/kan-agent/tree/main, track the `main` branch of [upstream linger](https://github.com/simplexai-labs/linger), track upstream

- kan-agent

  https://github.com/kan-linux/kan-agent/tree/kan-agent, the default branch, GUI path

#### How to carefully manage branches manually: One Local Repo with Two Remote GitHub Repositories

| remote 名字 | 目标仓库               | 归属           | 定位                                 | 常规交互                                       |
| ----------- | ---------------------- | -------------- | ------------------------------------ | ---------------------------------------------- |
| `upstream`  | simplexai-labs公开仓库 | simplexai-lab  | 原始上游，唯一的源码源头             | 只 `fetch` / 偶尔 `pull`，**不 push**          |
| `linger`    | 个人公开仓库           | 个人github账号 | 用于个人向上游提交PR                 | 本地 `main` 同步完成后 `git push linger main`  |
| `kan-agent` | Kan-Linux私有仓库      | kan-linux      | 内部开发仓：`kan-agent` 私有定制分支 | 内部分支的 `push`、`pull` 都走 `kan-agent`仓库 |

#### 核心原则

1. `main` 分支 = 干净上游基线。只跟着 `upstream` 更新，只推 `linger`仓库；不存放私有定制补丁、私有功能。
2. `kan-agent`等内部分支：基线可以基于 `main`，所有私有改动放这里，只和 `kan-agent`仓库交互。
3. 数据流单向优先：
   `upstream` → 本地 `main` → `kan-agent`
   尽量避免反过来把内部分支合并回 `main`，杜绝私有代码流入公开仓库。

#### 几条配套的习惯

- 每次操作分支尤其git push前，先快速确认：`git branch -v` + `git remote -v`；
- 新增 kan-agent 上的远程分支：`git fetch kan-agent` 先拉远程索引，再 checkout；
- `upstream` 可以配置 refspec 只跟踪它的主线，避免一次性抓取成千上万无关提交；

单本地仓库多 remote 的好处: 一套本地仓库/工作区统一承接上游同步、公开镜像、内部定制三条线，不用来回切多个本地目录/本地仓库。这个架构虽然 remote 多，但是只要角色固定、数据流方向守住，长期维护是稳定可控的。

#### 操作参考

1. 本地仓库配置 (团队成员都需要做)

```
 git remote add kan-agent git@github.com:kan-linux/kan-agent.git

 git remote add upstream  git@github.com:simplexai-labs/linger

 (这里是我自己个人github账号下的linger fork,便于我向上游提交PR, 如果团队成员没有向上游提交PR的计划,这一步不用做)
 git remote add linger    git@github.com:zhouwg/linger.git

```

2. 从本地仓库/工作区初始化本私有仓库(只需要做一次,已经完成)

```
 git branch -v
 git remote -v
 git push kan-agent kan-agent
```

3. 同步kan-linux私有仓库kan-agent的默认分支与本地仓库/工作区的默认分支

```
 git pull kan-agent kan-agent
```

4. 从本地仓库/工作区 同步 simplexai-labs公开仓库linger的默认分支

```
git checkout main

git branch -v

git remote -v

git config remote.upstream.fetch "+refs/heads/main:refs/remotes/upstream/main"

git fetch upstream main

git fetch upstream

git merge upstream/main

# for linear history, use
# git rebase upstream/main

git push kan-agent main (推送到kan-linux私有仓库kan-agent的main分支)

git push linger main (推送我打算向上游提交PR的个人github账号下的linger 仓库 main分支)

```

5. 拉取kan-linux私有仓库kan-agent的其它分支到本地仓库/工作区

```
[zhouwg@kan-linux kan-agent]$ git fetch kan-agent
remote: Enumerating objects: 113483, done.
remote: Counting objects: 100% (48/48), done.
remote: Compressing objects: 100% (39/39), done.
remote: Total 113483 (delta 24), reused 11 (delta 8), pack-reused 113435 (from 4)
Receiving objects: 100% (113483/113483), 111.64 MiB | 46.00 KiB/s, done.
Resolving deltas: 100% (80281/80281), done.
From github.com:kan-linux/kan-agent
 * [new branch]          contributors -> kan-agent/contributors
 * [new branch]          initial      -> kan-agent/initial
 * [new branch]          kan-agent    -> kan-agent/kan-agent
 * [new tag]             v0.0.4       -> v0.0.4
 * [new tag]             v0.0.5       -> v0.0.5
[zhouwg@kan-linux kan-agent]$ git checkout -b kan-agent kan-agent/kan-agent
branch 'kan-agent' set up to track 'kan-agent/kan-agent'.
Switched to a new branch 'kan-agent'
[zhouwg@kan-linux kan-agent]$ git checkout -b initial kan-agent/initial
branch 'initial' set up to track 'kan-agent/initial'.
Switched to a new branch 'initial'

```

6. 推送本地仓库/工作区的开发分支到kan-linux私有仓库kan-agent

```
[zhouwg@kan-linux kan-agent]$ git checkout linger-for-kanlinux
Switched to branch 'linger-for-kanlinux'
Your branch is up to date with 'kan-agent/linger-for-kanlinux'.
[zhouwg@kan-linux kan-agent]$ git checkout -b linger-customize
Switched to a new branch 'linger-customize'
[zhouwg@kan-linux kan-agent]$ git push kan-agent linger-customize
Enumerating objects: 44, done.
Counting objects: 100% (44/44), done.
Delta compression using up to 4 threads
Compressing objects: 100% (34/34), done.
Writing objects: 100% (34/34), 48.34 KiB | 9.67 MiB/s, done.
Total 34 (delta 21), reused 0 (delta 0), pack-reused 0 (from 0)
remote: Resolving deltas: 100% (21/21), completed with 10 local objects.
remote:
remote: Create a pull request for 'linger-customize' on GitHub by visiting:
remote:      https://github.com/kan-linux/kan-agent/pull/new/linger-customize
remote:
To github.com:kan-linux/kan-agent.git
 * [new branch]          linger-customize -> linger-customize
[zhouwg@kan-linux kan-agent]$

```

## Acknowledgements
- Thanks to [llama.cpp](https://github.com/ggml-org/llama.cpp)
- Thanks to [linger](https://github.com/simplexai-labs/linger)
- Thanks to the entire local AI community

## Trademarks

This project may include trademarks or logos belonging to third parties. Use of any third-party trademarks is governed by their respective policies.
