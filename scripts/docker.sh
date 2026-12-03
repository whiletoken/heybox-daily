#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)
cd "$ROOT_DIR"

COMPOSE_FILE=${HEYBOX_COMPOSE_FILE:-compose.yaml}
CONFIG_FILE=${HEYBOX_CONFIG_FILE:-private/config.json}
PANEL_PORT=${PANEL_PORT:-8790}

COMMAND=""
PANEL_ACTION=""
NO_BUILD=0
NO_CACHE=0
NO_TTY=0

usage() {
  cat <<'EOF'
用法：./scripts/docker.sh [命令] [选项]

命令：
  start               构建镜像；若未登录则先引导短信登录，随后执行当天任务（默认）
  panel [动作]        管理自部署 Web 面板（动作：up[默认]、down、restart、logs、build）
  build               构建 heybox、login 和 panel 镜像
  login               构建镜像并执行短信登录（生成或更新 private/config.json）
  check               构建镜像并查看今日任务进度
  run                 构建镜像并执行当天未完成的任务
  help                显示此帮助信息

选项：
  --no-build          跳过镜像构建（适合已构建后的定时任务或快速启动）
  --no-cache          构建镜像时不使用缓存
  -T, --no-tty        禁用伪终端分配（非交互环境会自动启用）
  -h, --help          显示此帮助信息

环境变量：
  PANEL_PORT          Web 面板宿主机映射端口（默认 8790）

示例：
  ./scripts/docker.sh
  ./scripts/docker.sh panel
  ./scripts/docker.sh panel down
  ./scripts/docker.sh login
  ./scripts/docker.sh check --no-build
  ./scripts/docker.sh run --no-build -T
EOF
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "错误：未找到 docker 命令，请先安装 Docker。" >&2
    exit 1
  fi
  if ! docker compose version >/dev/null 2>&1; then
    echo "错误：docker compose 不可用，请确认已安装 Docker Compose v2。" >&2
    exit 1
  fi
}

compose() {
  docker compose -f "$COMPOSE_FILE" "$@"
}

ensure_dirs() {
  mkdir -p private state
  chmod 700 private
}

build_services() {
  if [ "$NO_BUILD" -eq 1 ]; then
    return 0
  fi
  if [ "$NO_CACHE" -eq 1 ]; then
    compose build --no-cache "$@"
  else
    compose build "$@"
  fi
}

is_non_interactive() {
  [ "$NO_TTY" -eq 1 ] || [ ! -t 0 ]
}

run_login() {
  if is_non_interactive; then
    echo "错误：短信登录需要交互式终端，请在终端中运行：./scripts/docker.sh login" >&2
    exit 1
  fi
  compose run --rm login
}

run_heybox() {
  subcmd=$1
  if is_non_interactive; then
    compose run --rm -T heybox "$subcmd"
  else
    compose run --rm heybox "$subcmd"
  fi
}

require_config() {
  if [ ! -f "$CONFIG_FILE" ]; then
    echo "错误：未找到账号配置 $CONFIG_FILE，请先运行：./scripts/docker.sh login" >&2
    exit 1
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-build)
      NO_BUILD=1
      ;;
    --no-cache)
      NO_CACHE=1
      ;;
    -T|--no-tty)
      NO_TTY=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    start|panel|build|login|check|run|help)
      if [ "$COMMAND" = "panel" ] && [ -z "$PANEL_ACTION" ] && [ "$1" = "build" ]; then
        PANEL_ACTION=$1
      elif [ -n "$COMMAND" ]; then
        echo "错误：只能指定一个命令（已指定 '$COMMAND'，多余参数 '$1'）。" >&2
        exit 1
      else
        COMMAND=$1
      fi
      ;;
    up|down|restart|logs)
      if [ "$COMMAND" != "panel" ] || [ -n "$PANEL_ACTION" ]; then
        echo "错误：未知参数 '$1'，请使用 --help 查看用法。" >&2
        exit 1
      fi
      PANEL_ACTION=$1
      ;;
    *)
      echo "错误：未知参数 '$1'，请使用 --help 查看用法。" >&2
      exit 1
      ;;
  esac
  shift
done

COMMAND=${COMMAND:-start}

if [ "$COMMAND" = "help" ]; then
  usage
  exit 0
fi

require_docker

case "$COMMAND" in
  build)
    build_services heybox login panel
    ;;
  panel)
    PANEL_ACTION=${PANEL_ACTION:-up}
    case "$PANEL_ACTION" in
      up)
        ensure_dirs
        build_services panel
        compose up -d panel
        echo "Web 面板已启动：http://localhost:${PANEL_PORT}"
        ;;
      down)
        compose rm -sf panel
        ;;
      restart)
        compose restart panel
        echo "Web 面板已重启：http://localhost:${PANEL_PORT}"
        ;;
      logs)
        compose logs -f --tail=100 panel
        ;;
      build)
        build_services panel
        ;;
    esac
    ;;
  login)
    ensure_dirs
    build_services heybox login
    run_login
    ;;
  check|run)
    ensure_dirs
    build_services heybox login
    require_config
    run_heybox "$COMMAND"
    ;;
  start)
    ensure_dirs
    build_services heybox login
    if [ ! -f "$CONFIG_FILE" ]; then
      echo "未检测到账号配置 ($CONFIG_FILE)，开始执行短信登录..."
      run_login
      require_config
    fi
    run_heybox run
    ;;
esac
