## Overview
## Overview
[Linger](https://github.com/simplexai-labs/linger) is An Open-Source Personal Agent That Runs Fully on Your PC, official website: https://heylinger.com/

Linger-for-KanLinux is customized Linger for Kan-Linux OS. **The fully source code of Linger-for-KanLinux can be found at this branch**:



Below are **the steps to build and deploy and use Linger-for-KanLinux in Kan-Linux** (**since Kan-Linux v0.3.6**, which was released on Dec 12, 2026) and **tested&verified in Kan-Linux v0.8.9**(which was released on Dec 26, 2026).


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
