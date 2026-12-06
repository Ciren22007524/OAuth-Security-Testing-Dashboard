// Worker 只把請求轉給唯一的儀表板容器。
import { Container, getContainer } from '@cloudflare/containers';

export class OAuthLab extends Container {
  defaultPort = 3000;
  sleepAfter = '15m';
  // 公開展示只跑內建模擬器（測試目標都在容器內的 127.0.0.1），不需要對外連線。
  enableInternet = false;
  pingEndpoint = 'api/health';

  constructor(ctx, env) {
    super(ctx, env);
    this.envVars = { PUBLIC_DEMO_HOSTS: env.PUBLIC_DEMO_HOSTS };
  }
}

export default {
  async fetch(request, env) {
    return getContainer(env.OAUTH_LAB, 'shared').fetch(request);
  },
};
