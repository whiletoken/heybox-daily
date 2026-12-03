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
  start               构建并启动 Web 面板（默认）；访问页面后再在网页中登录与操作
  panel [动作]        管理 Web 面板（动作：up[默认]、down、restart、logs、build）
  down                停止并移除 Web 面板容器（等同于 panel down）
  restart             重启 Web 面板容器（等同于 panel restart）
  logs                查看 Web 面板日志（等同于 panel logs）
  build               构建 panel、heybox 和 login 镜像
  login               [CLI 模式] 构建镜像并在终端执行短信登录
  check               [CLI 模式] 构建镜像并查看今日任务进度
  run                 [CLI 模式] 构建镜像并执行当天未完成的任务
  help                显示此帮助信息

选项：
  --no-build          跳过镜像构建（适合已构建后的快速启动或定时任务）
  --no-cache          构建镜像时不使用缓存
  -T, --no-tty        禁用伪终端分配（非交互环境会自动启用）
  -h, --help          显示此帮助信息

环境变量：
  PANEL_PORT          Web 面板宿主机映射端口（默认 8790）

示例：
  ./scripts/docker.sh                  # 一键打包并启动 Web 面板
  ./scripts/docker.sh logs             # 查看 Web 面板日志
  ./scripts/docker.sh down             # 停止并移除 Web 面板容器
  ./scripts/docker.sh check --no-build # 使用 CLI 模式查看进度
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
    echo "错误：终端短信登录需要交互式终端，请运行 ./scripts/docker.sh login 或直接访问 Web 面板完成登录。" >&2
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
    echo "错误：未找到账号配置 $CONFIG_FILE，请先访问 Web 面板登录，或运行 ./scripts/docker.sh login" >&2
    exit 1
  fi
}

panel_up() {
  ensure_dirs
  build_services panel
  compose up -d panel
  echo "Web 面板已启动：http://localhost:${PANEL_PORT}"
  echo "请先在浏览器打开上述页面，在网页中完成短信登录、任务执行、抽奖参与和定时配置。"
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
    start|panel|down|restart|logs|build|login|check|run|help)
      if [ "$COMMAND" = "panel" ] && [ -z "$PANEL_ACTION" ]; then
        case "$1" in
          down|restart|logs|build)
            PANEL_ACTION=$1
            ;;
          *)
            echo "错误：只能指定一个命令（已指定 '$COMMAND'，多余参数 '$1'）。" >&2
            exit 1
            ;;
        esac
      elif [ -n "$COMMAND" ]; then
        echo "错误：只能指定一个命令（已指定 '$COMMAND'，多余参数 '$1'）。" >&2
        exit 1
      else
        COMMAND=$1
      fi
      ;;
    up)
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
  start)
    panel_up
    ;;
  build)
    build_services panel heybox login
    ;;
  panel)
    PANEL_ACTION=${PANEL_ACTION:-up}
    case "$PANEL_ACTION" in
      up)
        panel_up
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
esac
