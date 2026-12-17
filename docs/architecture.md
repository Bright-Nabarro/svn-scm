# Architecture

## 整体架构

```mermaid
flowchart TB
    VS["VS Code Extension Host"]

    subgraph INIT["① 插件初始化层"]
        EXT["extension.ts<br/>插件入口、依赖组装、生命周期管理"]
        FIND["SvnFinder<br/>查找 SVN 可执行文件"]
        CONFIG["Configuration<br/>配置管理"]
    end

    subgraph UI["② VS Code 交互层"]
        CMD["Commands<br/>Add / Commit / Update / Revert"]
        SCMUI["Source Control<br/>待提交文件、冲突、暂存"]
        HISTORY["HistoryView<br/>提交历史、文件历史"]
        BLAME["BlameController<br/>行注释、左侧信息列"]
        DIFF["FileSystemProvider<br/>Diff、历史版本文件"]
        BAR["StatusBar / Contexts<br/>状态栏、菜单可用性"]
    end

    subgraph MANAGER["③ 工作副本管理层"]
        SCM["SourceControlManager<br/>工作副本发现、路由、生命周期"]
        REG["RepositoryRegistry<br/>仓库注册与路径匹配"]
        WC["WorkingCopySourceControl<br/>每个物理工作副本一个 SCM Provider"]
    end

    subgraph BUSINESS["④ 业务层"]
        REPO["Repository<br/>管理单个工作区范围内的 SVN 操作与状态"]
        OP["Operations<br/>操作并发与调度"]
        WATCH["Watchers<br/>文件及 SVN 元数据监听"]
        INC["IncrementalStatus<br/>增量状态刷新"]
        SNAP["StatusSnapshot<br/>启动状态快照"]
        STAGE["StagingCoordinator<br/>暂存管理"]
        RESOURCE["Resource<br/>文件状态与展示模型"]
    end

    subgraph DRIVER["⑤ SVN 命令封装层"]
        SVNREPO["svnRepository.ts · BaseRepository<br/>组装具体 SVN 命令"]
        PARSER["Parser<br/>解析 XML、日志、Blame"]
        SVN["Svn<br/>执行命令、编码、日志、错误处理"]
        PROCESS["svnProcess.ts<br/>子进程管理、取消"]
    end

    subgraph SYSTEM["⑥ 外部系统"]
        CLI["本地 SVN 命令行"]
        DISK["本地工作副本 / .svn"]
        SERVER["远程 SVN Server"]
    end

    VS --> EXT
    EXT --> FIND
    EXT --> CONFIG
    EXT --> SCM
    EXT --> UI

    CMD --> SCM
    HISTORY --> SCM
    BLAME --> SCM
    DIFF --> SCM
    BAR --> SCM

    SCM --> REG
    SCM --> WC
    SCM --> REPO

    REPO --> OP
    WATCH --> REPO
    INC --> REPO
    REPO --> SNAP
    REPO --> STAGE
    REPO --> RESOURCE
    RESOURCE --> WC
    WC --> SCMUI

    REPO --> SVNREPO
    SVNREPO --> PARSER
    SVNREPO --> SVN
    SVN --> PROCESS
    PROCESS --> CLI

    CLI --> DISK
    CLI --> SERVER
    DISK -.文件变化.-> WATCH

    style EXT fill:#dbeafe,stroke:#2563eb,color:#111
    style SCM fill:#fef3c7,stroke:#d97706,color:#111
    style REPO fill:#dcfce7,stroke:#16a34a,color:#111
    style SVNREPO fill:#f3e8ff,stroke:#9333ea,color:#111
    style SVN fill:#f3e8ff,stroke:#9333ea,color:#111
    style BLAME fill:#fee2e2,stroke:#dc2626,color:#111
```

## 启动流程

```mermaid
sequenceDiagram
    participant VS as VS Code
    participant EXT as extension.ts
    participant FS as FileSystemProvider
    participant Finder as SvnFinder
    participant SCM as SourceControlManager
    participant Repo as Repository
    participant CLI as SVN CLI
    participant UI as Views / Blame

    VS->>EXT: activate()
    EXT->>EXT: 注册配置、OutputChannel
    EXT->>FS: 注册 svn: 和 tempsvnfs:
    EXT->>Finder: 查找 SVN
    Finder->>CLI: 检查可执行文件和版本
    CLI-->>Finder: SVN 版本信息
    Finder-->>EXT: SVN 路径和版本

    EXT->>EXT: 创建 Svn 实例
    EXT->>SCM: 创建 SourceControlManager
    EXT->>EXT: 注册命令和增量刷新机制
    EXT->>SCM: initialize()
    SCM->>SCM: 扫描工作区文件夹

    loop 每个发现的工作区范围
        SCM->>CLI: 查询工作副本信息
        CLI-->>SCM: 工作副本根目录等信息
        SCM->>Repo: 创建 Repository
        Repo->>Repo: 注册 Watchers
        Repo->>CLI: 启动初始 status
    end

    SCM-->>EXT: 工作副本发现完成
    Note over Repo,CLI: 初始 status 可能仍在执行
    EXT->>UI: 创建 BlameController
    EXT->>UI: 创建 HistoryView、TreeView
    EXT->>UI: 初始化 Contexts
    EXT-->>VS: 插件初始化完成
```
