import { LoginChallengeManager } from './login.js';
import { createPanelServer } from './server.js';
import { PanelService } from './service.js';
import { PanelStore } from './store.js';

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 8790);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`无效端口：${process.env.PORT}`);
}

const store = new PanelStore();
const service = new PanelService({ store });
const login = new LoginChallengeManager({ store });
const server = createPanelServer({ service, login });

service.startScheduler();
server.listen(port, host, () => {
  console.log(`Heybox Daily Web 面板已启动：http://${host}:${port}`);
});

function shutdown(): void {
  service.stopScheduler();
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
