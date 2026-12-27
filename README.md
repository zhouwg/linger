## Overview

Kan-Agent: The native agent subsystem of Kan-Linux, powered by local AI community.

It autonomously builds, deploys, audits, rolls back and troubleshooting system components, replacing traditional package managers and app stores in traditional Linux distributions.

2026 marks a turning point: local AI is widely accepted, consumer hardware and local inference stacks are mature. Kan-Agent cuts out the centralized binary distribution middleman, pulling source code directly from upstream repositories. Auditing, patching, building and deployment all happen locally, an analogy similar to Dell’s direct‑sale model.

A core feature of **Kan-Linux is the absence of traditional package managers (apt, dnf, pacman, ...)**. Kan-Agent is an agent-first system orchestrator.
No conventional package manager required. Local inference, reproducible builds, fine-grained permission control, safe rollback.


## Description

#### Introducing Kan-Agent 1.0

[Kan-Agent](https://github.com/kan-linux/kan-agent/tree/kan-agent-v1) 1.0 is our **self-made**(based on [Pi](https://github.com/earendil-works/pi) + [llama.cpp](https://github.com/ggml-org/llama.cpp)), **fully local AI** and native agent subsystem of Kan-Linux. 这是我们自己开发的,与linger没有任何关系,当前只有命令行,没有GUI,最大的优点是发布包可以做的很小.

#### Introducing Kan-Agent 2.0

[Kan-Agent](https://github.com/kan-linux/kan-agent/tree/kan-agent-v2) 2.0 (based on [linger](https://github.com/simplexai-labs/linger) + [llama.cpp](https://github.com/ggml-org/llama.cpp))) is **local-first** AI and native agent subsystem for Kan-Linux, **built on top of [linger](https://heylinger.com/) with [extensive customizations](https://github.com/kan-linux/kan-agent/tree/linger-for-kanlinux)**. **The binary built from [this branch](https://github.com/kan-linux/kan-agent/tree/linger-for-kanlinux) is distributed within the Kan-Linux OS**(Please refer to the copyright notices included in the image). 这是基于linger做的,为了减小发布包大小,没有使用上游的CEF GUI方案,用的浏览器方案. Linger-for-KanLinux 1.0 was released on Dec 12, 2026, alongside Kan-Linux v0.3.6.

#### Introducing Kan-Agent 3.0

[Kan-Agent](https://github.com/kan-linux/kan-agent) 3.0(based on [linger](https://github.com/simplexai-labs/linger) + [llama.cpp](https://github.com/ggml-org/llama.cpp)) is **local-first** AI and native agent subsystem of Kan-Linux, we will deeply integrate linger-for-kanlinux with OS kernel and internal components,  **The binary is exclusively distributed within the Kan-Linux OS**, Kan-Agent 3.0 will be released on Dec 12, 2026,  alongside Kan-Linux v0.8.8. 这是基于linger做的,因为Kan-Agent 2.0无法解决启动/退出语义问题,使用了上游CEF GUI方案,最大的问题是发布包太大,近600MiB.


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


```
git clone git@github.com:zhouwg/linger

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



- Thanks to [llama.cpp](https://github.com/ggml-org/llama.cpp)
- Thanks to [linger](https://github.com/simplexai-labs/linger)
- Thanks to the entire local AI community

## Trademarks

This project may include trademarks or logos belonging to third parties. Use of any third-party trademarks is governed by their respective policies.
