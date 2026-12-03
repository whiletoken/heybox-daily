const el = {
  beijingClock: document.getElementById('beijing-clock'),
  statusBanner: document.getElementById('status-banner'),
  refreshBtn: document.getElementById('refresh-btn'),
  runAllBtn: document.getElementById('run-all-btn'),
  openLoginBtn: document.getElementById('open-login-btn'),
  accountsGrid: document.getElementById('accounts-grid'),
  activitiesAccountLabel: document.getElementById('activities-account-label'),
  loadActivitiesBtn: document.getElementById('load-activities-btn'),
  activitiesBody: document.getElementById('activities-body'),
  scheduleForm: document.getElementById('schedule-form'),
  scheduleEnabled: document.getElementById('schedule-enabled'),
  scheduleTime: document.getElementById('schedule-time'),
  lastScheduledInfo: document.getElementById('last-scheduled-info'),
  saveScheduleBtn: document.getElementById('save-schedule-btn'),
  historyContainer: document.getElementById('history-container'),
  loginDialog: document.getElementById('login-dialog'),
  closeLoginBtn: document.getElementById('close-login-btn'),
  cancelLoginBeginBtn: document.getElementById('cancel-login-begin-btn'),
  loginError: document.getElementById('login-error'),
  loginBeginForm: document.getElementById('login-begin-form'),
  loginPhone: document.getElementById('login-phone'),
  sendCodeBtn: document.getElementById('send-code-btn'),
  loginVerifyForm: document.getElementById('login-verify-form'),
  loginSentHint: document.getElementById('login-sent-hint'),
  loginCode: document.getElementById('login-code'),
  restartLoginBtn: document.getElementById('restart-login-btn'),
  verifyCodeBtn: document.getElementById('verify-code-btn'),
  loginCaptchaStep: document.getElementById('login-captcha-step'),
  restartCaptchaBtn: document.getElementById('restart-captcha-btn'),
  launchCaptchaBtn: document.getElementById('launch-captcha-btn'),
  confirmDialog: document.getElementById('confirm-dialog'),
  confirmTitle: document.getElementById('confirm-dialog-title'),
  confirmMessage: document.getElementById('confirm-dialog-message'),
  confirmFollowList: document.getElementById('confirm-follow-list'),
  closeConfirmBtn: document.getElementById('close-confirm-btn'),
  confirmOkBtn: document.getElementById('confirm-ok-btn'),
};

const TASK_LABELS = {
  sign: '每日签到',
  '1': '分享帖子',
  '19': '分享游戏',
  '31': '分享评价',
};

const ACTIVITY_ACTION_LABELS = {
  available: '一键参与',
  follow_required: '关注并参与',
  blocked: '暂不可参与',
  joined: '完成分享',
  completed: '已参与',
  ended: '已结束',
};

const state = {
  overview: null,
  selectedAccountId: null,
  activitiesByAccount: new Map(),
  busyAccounts: new Set(),
  challengeId: null,
  captchaAppId: null,
  captchaExpiresAt: 0,
};

let captchaScriptPromise = null;

function createNode(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showBanner(message, type = 'success') {
  el.statusBanner.textContent = message;
  el.statusBanner.className = `banner is-${type}`;
  el.statusBanner.hidden = false;
}

function clearBanner() {
  el.statusBanner.hidden = true;
  el.statusBanner.textContent = '';
}

function formatBeijingTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const shifted = new Date(date.getTime() + 8 * 3600_000).toISOString();
  return `${shifted.slice(5, 10)} ${shifted.slice(11, 16)}`;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `请求失败 (${response.status})`);
  }
  return data;
}

function confirmAction({ title, message, confirmLabel = '确认', followAccounts = [] }) {
  return new Promise((resolve) => {
    el.confirmTitle.textContent = title;
    el.confirmMessage.textContent = message;
    el.confirmOkBtn.textContent = confirmLabel;
    if (followAccounts.length > 0) {
      const items = followAccounts.map((acc) => createNode('li', '', `${acc.name} (ID: ${acc.id})`));
      el.confirmFollowList.replaceChildren(...items);
      el.confirmFollowList.hidden = false;
    } else {
      el.confirmFollowList.replaceChildren();
      el.confirmFollowList.hidden = true;
    }

    const onClose = () => {
      const accepted = el.confirmDialog.returnValue === 'confirm';
      el.confirmDialog.returnValue = '';
      el.confirmDialog.removeEventListener('close', onClose);
      resolve(accepted);
    };
    el.confirmDialog.addEventListener('close', onClose);
    el.confirmDialog.showModal();
  });
}

function statusBadgeInfo(account) {
  if (account.status === 'auth_expired') return { text: '登录已过期', cls: 'badge-danger' };
  if (!account.enabled || account.status === 'paused') return { text: '已暂停', cls: 'badge-warning' };
  return { text: '正常', cls: 'badge-success' };
}

function openLoginModal() {
  resetLoginModal();
  el.loginDialog.showModal();
}

function renderAccounts() {
  const accounts = state.overview?.accounts || [];
  el.runAllBtn.disabled = !accounts.some((item) => item.enabled && item.status !== 'auth_expired');
  if (accounts.length === 0) {
    const empty = createNode('div', 'empty-onboarding');
    empty.appendChild(createNode('h3', '', '欢迎使用 Heybox Daily 控制台'));
    empty.appendChild(
      createNode(
        'p',
        '',
        '尚未绑定小黑盒账号。请先在页面中完成短信登录（支持腾讯人机验证），随后即可检查或执行每日任务、参与抽奖活动以及开启每日定时自动运行。',
      ),
    );
    const cta = createNode('button', 'btn btn-primary', '立即短信登录');
    cta.type = 'button';
    cta.addEventListener('click', openLoginModal);
    empty.appendChild(cta);
    el.accountsGrid.replaceChildren(empty);
    state.selectedAccountId = null;
    renderActivities();
    return;
  }

  if (!accounts.some((item) => item.id === state.selectedAccountId)) {
    state.selectedAccountId = accounts[0].id;
  }

  const runningIds = new Set(state.overview?.runningAccountIds || []);
  const cards = accounts.map((account) => {
    const isBusy = state.busyAccounts.has(account.id) || runningIds.has(account.id);
    const isSelected = account.id === state.selectedAccountId;
    const card = createNode('article', `account-card${isSelected ? ' is-selected' : ''}`);

    const top = createNode('div', 'account-top');
    const identity = createNode('div', 'account-identity');
    const nickname = account.profile?.nickname || `盒友 ${account.id}`;

    if (account.profile?.avatar) {
      const img = document.createElement('img');
      img.className = 'avatar';
      img.src = account.profile.avatar;
      img.alt = '';
      img.width = 40;
      img.height = 40;
      img.loading = 'lazy';
      identity.appendChild(img);
    } else {
      identity.appendChild(createNode('div', 'avatar avatar-fallback', nickname.slice(0, 1).toUpperCase()));
    }

    const nameWrap = createNode('div');
    nameWrap.appendChild(createNode('div', 'account-name', nickname));
    nameWrap.appendChild(createNode('div', 'account-id', `ID: ${account.id}`));
    identity.appendChild(nameWrap);

    const badgeInfo = statusBadgeInfo(account);
    const badge = createNode('span', `badge ${badgeInfo.cls}`, isBusy ? '执行中…' : badgeInfo.text);
    top.append(identity, badge);
    card.appendChild(top);

    const check = account.lastCheck;
    const metrics = createNode('div', 'metrics-row');
    const expText = check ? `${check.exp}${check.level !== undefined ? ` (Lv.${check.level})` : ''}` : '—';
    const coinText = check ? String(check.coin) : '—';
    const batteryText = check && check.battery !== undefined ? String(check.battery) : '—';
    for (const [label, value] of [
      ['经验', expText],
      ['H 币', coinText],
      ['电量', batteryText],
    ]) {
      const item = createNode('div', 'metric-item');
      item.append(createNode('span', 'metric-label', label), createNode('span', 'metric-value', value));
      metrics.appendChild(item);
    }
    card.appendChild(metrics);

    const taskList = createNode('ul', 'task-list');
    const isTodayCheck = check && check.date === state.overview?.beijingToday;
    const tasksById = new Map((check?.tasks || []).map((t) => [t.id, t]));
    for (const id of ['sign', '1', '19', '31']) {
      const done = isTodayCheck && (id === 'sign' ? check.signed : tasksById.get(id)?.state === 'finish');
      const pill = createNode('li', `task-pill${done ? ' is-done' : ''}`);
      pill.append(
        createNode('span', '', TASK_LABELS[id]),
        createNode('span', '', isTodayCheck ? (done ? '已完成' : '未完成') : '待检查'),
      );
      taskList.appendChild(pill);
    }
    card.appendChild(taskList);

    const runInfoText = account.lastRun
      ? `最近执行（${formatBeijingTime(account.lastRun.at)}）：${account.lastRun.message}`
      : '尚未执行任务';
    card.appendChild(createNode('p', 'account-meta', runInfoText));

    const actions = createNode('div', 'account-actions');

    const selectBtn = createNode('button', 'btn btn-secondary btn-sm', isSelected ? '已选活动账号' : '查看抽奖');
    selectBtn.type = 'button';
    selectBtn.addEventListener('click', () => {
      state.selectedAccountId = account.id;
      renderAccounts();
      renderActivities();
    });

    const checkBtn = createNode('button', 'btn btn-secondary btn-sm', '检查状态');
    checkBtn.type = 'button';
    checkBtn.disabled = isBusy;
    checkBtn.addEventListener('click', () => void handleCheckAccount(account.id));

    const runBtn = createNode('button', 'btn btn-primary btn-sm', '立即执行');
    runBtn.type = 'button';
    runBtn.disabled = isBusy;
    runBtn.addEventListener('click', () => void handleRunAccount(account.id));

    const toggleBtn = createNode('button', 'btn btn-secondary btn-sm', account.enabled ? '暂停自动' : '恢复自动');
    toggleBtn.type = 'button';
    toggleBtn.disabled = isBusy;
    toggleBtn.addEventListener('click', () => void handleToggleAccount(account.id, !account.enabled));

    const deleteBtn = createNode('button', 'btn btn-danger btn-sm', '删除');
    deleteBtn.type = 'button';
    deleteBtn.disabled = isBusy;
    deleteBtn.addEventListener('click', () => void handleDeleteAccount(account));

    actions.append(selectBtn, checkBtn, runBtn, toggleBtn, deleteBtn);
    card.appendChild(actions);
    return card;
  });

  el.accountsGrid.replaceChildren(...cards);
  renderActivities();
}

function renderActivities() {
  const account = (state.overview?.accounts || []).find((item) => item.id === state.selectedAccountId);
  if (!account) {
    el.activitiesAccountLabel.textContent = '请先添加并选择一个账号';
    el.loadActivitiesBtn.disabled = true;
    el.activitiesBody.replaceChildren(createNode('p', 'empty-hint', '添加账号后可在此浏览并参与小黑盒抽奖活动。'));
    return;
  }

  const label = account.profile?.nickname ? `${account.profile.nickname} (${account.id})` : account.id;
  el.activitiesAccountLabel.textContent = `当前账号：${label}`;
  el.loadActivitiesBtn.disabled = account.status === 'auth_expired';

  const items = state.activitiesByAccount.get(account.id);
  if (!items) {
    el.activitiesBody.replaceChildren(createNode('p', 'empty-hint', '点击右上角“刷新活动”获取可参与的抽奖列表。'));
    return;
  }
  if (items.length === 0) {
    el.activitiesBody.replaceChildren(createNode('p', 'empty-hint', '当前没有进行中的抽奖活动。'));
    return;
  }

  const rows = items.map((item) => {
    const row = createNode('div', 'activity-item');
    const info = createNode('div', 'activity-info');
    info.appendChild(createNode('div', 'activity-title', item.name));

    const parts = [];
    if (item.prizeCount !== null) parts.push(`奖品 ${item.prizeCount} 份`);
    if (item.tickets !== null) parts.push(`我的抽奖券 ${item.tickets} 张`);
    if (item.endTime) parts.push(`截止 ${item.endTime}`);
    if (item.reason) parts.push(item.reason);
    info.appendChild(createNode('div', 'activity-meta', parts.join(' · ') || '进行中'));

    const actionable = ['available', 'follow_required', 'joined'].includes(item.status);
    const btn = createNode(
      'button',
      `btn btn-sm ${actionable ? 'btn-primary' : 'btn-secondary'}`,
      ACTIVITY_ACTION_LABELS[item.status] || item.status,
    );
    btn.type = 'button';
    btn.disabled = !actionable || state.busyAccounts.has(account.id);
    btn.addEventListener('click', () => void handleJoinActivity(account.id, item));

    row.append(info, btn);
    return row;
  });
  el.activitiesBody.replaceChildren(...rows);
}

function renderSchedule() {
  const settings = state.overview?.settings;
  if (!settings) return;
  el.scheduleEnabled.checked = Boolean(settings.scheduleEnabled);
  el.scheduleTime.value = settings.scheduleTime || '09:15';
  el.lastScheduledInfo.textContent = settings.lastScheduledDate
    ? `最近一次定时触发日期：${settings.lastScheduledDate}`
    : '尚未触发自动定时任务';
}

function renderHistory() {
  const history = state.overview?.history || [];
  if (history.length === 0) {
    el.historyContainer.replaceChildren(createNode('p', 'empty-hint', '暂无执行记录。'));
    return;
  }

  const table = createNode('table', 'history-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const text of ['时间', '方式', '账号', '状态', '详情']) {
    headRow.appendChild(createNode('th', '', text));
  }
  thead.appendChild(headRow);

  const tbody = document.createElement('tbody');
  for (const item of history.slice(0, 50)) {
    const tr = document.createElement('tr');
    tr.appendChild(createNode('td', '', formatBeijingTime(item.at)));
    tr.appendChild(createNode('td', '', item.trigger === 'schedule' ? '定时' : '手动'));
    tr.appendChild(createNode('td', '', item.nickname ? `${item.nickname} (${item.accountId})` : item.accountId));
    const statusTd = document.createElement('td');
    statusTd.appendChild(createNode('span', `badge ${item.ok ? 'badge-success' : 'badge-danger'}`, item.ok ? '成功' : '失败'));
    tr.appendChild(statusTd);
    tr.appendChild(createNode('td', '', item.message));
    tbody.appendChild(tr);
  }

  table.append(thead, tbody);
  el.historyContainer.replaceChildren(table);
}

async function refreshOverview() {
  const data = await api('/api/overview');
  state.overview = data;
  el.beijingClock.textContent = `北京时间 ${data.beijingToday} ${data.beijingNow}`;
  renderAccounts();
  renderSchedule();
  renderHistory();
}

async function handleCheckAccount(id) {
  clearBanner();
  state.busyAccounts.add(id);
  renderAccounts();
  try {
    await api(`/api/accounts/${id}/check`, { method: 'POST' });
    await refreshOverview();
    showBanner(`账号 ${id} 状态已更新`, 'success');
  } catch (error) {
    showBanner(error.message, 'error');
    await refreshOverview().catch(() => {});
  } finally {
    state.busyAccounts.delete(id);
    renderAccounts();
  }
}

async function handleRunAccount(id) {
  clearBanner();
  state.busyAccounts.add(id);
  renderAccounts();
  try {
    const result = await api(`/api/accounts/${id}/run`, { method: 'POST' });
    await refreshOverview();
    showBanner(result.message, result.ok ? 'success' : 'error');
  } catch (error) {
    showBanner(error.message, 'error');
  } finally {
    state.busyAccounts.delete(id);
    renderAccounts();
  }
}

async function handleRunAll() {
  clearBanner();
  el.runAllBtn.disabled = true;
  try {
    const data = await api('/api/accounts/run-all', { method: 'POST' });
    state.overview = data.overview;
    renderAccounts();
    renderSchedule();
    renderHistory();
    const okCount = data.results.filter((r) => r.ok).length;
    showBanner(`批量执行完成：${okCount}/${data.results.length} 个账号成功`, okCount === data.results.length ? 'success' : 'error');
  } catch (error) {
    showBanner(error.message, 'error');
  } finally {
    el.runAllBtn.disabled = false;
  }
}

async function handleToggleAccount(id, enabled) {
  clearBanner();
  try {
    await api(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
    await refreshOverview();
    showBanner(enabled ? `账号 ${id} 已恢复自动任务` : `账号 ${id} 已暂停自动任务`, 'success');
  } catch (error) {
    showBanner(error.message, 'error');
  }
}

async function handleDeleteAccount(account) {
  const name = account.profile?.nickname ? `${account.profile.nickname} (${account.id})` : account.id;
  const confirmed = await confirmAction({
    title: '删除账号',
    message: `确认从面板删除账号 ${name}？如果 private/config.json 对应同一账号也会一并清理。`,
    confirmLabel: '确认删除',
  });
  if (!confirmed) return;

  try {
    await api(`/api/accounts/${account.id}`, { method: 'DELETE' });
    state.activitiesByAccount.delete(account.id);
    await refreshOverview();
    showBanner(`账号 ${account.id} 已删除`, 'success');
  } catch (error) {
    showBanner(error.message, 'error');
  }
}

async function handleLoadActivities() {
  const id = state.selectedAccountId;
  if (!id) return;
  clearBanner();
  el.loadActivitiesBtn.disabled = true;
  el.activitiesBody.replaceChildren(createNode('p', 'empty-hint', '正在加载抽奖活动…'));
  try {
    const data = await api(`/api/accounts/${id}/activities`);
    state.activitiesByAccount.set(id, data.activities || []);
    renderActivities();
  } catch (error) {
    el.activitiesBody.replaceChildren(createNode('p', 'empty-hint', `加载失败：${error.message}`));
    await refreshOverview().catch(() => {});
  } finally {
    el.loadActivitiesBtn.disabled = false;
  }
}

async function handleJoinActivity(accountId, item) {
  let approvedFollowIds = [];
  if (item.status === 'follow_required' && item.followAccounts.length > 0) {
    const confirmed = await confirmAction({
      title: '关注并参与抽奖',
      message: `参与“${item.name}”需要先关注以下账号，是否继续？`,
      confirmLabel: '确认关注并参与',
      followAccounts: item.followAccounts,
    });
    if (!confirmed) return;
    approvedFollowIds = item.followAccounts.map((acc) => acc.id);
  }

  clearBanner();
  state.busyAccounts.add(accountId);
  renderActivities();
  try {
    const data = await api(`/api/accounts/${accountId}/activities/${item.id}/join`, {
      method: 'POST',
      body: JSON.stringify({ approvedFollowIds }),
    });
    const list = state.activitiesByAccount.get(accountId) || [];
    state.activitiesByAccount.set(
      accountId,
      list.map((row) => (row.id === data.activity.id ? data.activity : row)),
    );
    renderActivities();
    showBanner(`活动“${item.name}”操作已完成`, 'success');
  } catch (error) {
    showBanner(error.message, 'error');
  } finally {
    state.busyAccounts.delete(accountId);
    renderActivities();
  }
}

function setLoginError(message = '') {
  el.loginError.textContent = message;
  el.loginError.hidden = !message;
}

function showLoginStep(step) {
  el.loginBeginForm.hidden = step !== 'begin';
  el.loginVerifyForm.hidden = step !== 'verify';
  el.loginCaptchaStep.hidden = step !== 'captcha';
}

function resetLoginModal() {
  if (state.challengeId) {
    void api('/api/login/cancel', {
      method: 'POST',
      body: JSON.stringify({ challengeId: state.challengeId }),
    }).catch(() => {});
  }
  state.challengeId = null;
  state.captchaAppId = null;
  state.captchaExpiresAt = 0;
  el.loginBeginForm.reset();
  el.loginVerifyForm.reset();
  setLoginError('');
  showLoginStep('begin');
}

function handleLoginStepResponse(data) {
  if (data.status === 'authenticated') {
    state.challengeId = null;
    el.loginDialog.close();
    state.selectedAccountId = data.account.id;
    void refreshOverview().then(() => {
      showBanner(`账号 ${data.account.profile?.nickname || data.account.id} 登录成功`, 'success');
    });
    return;
  }
  state.challengeId = data.challengeId;
  if (data.status === 'captcha') {
    state.captchaAppId = data.appId;
    state.captchaExpiresAt = data.expiresAt;
    setLoginError(data.message || '');
    showLoginStep('captcha');
    return;
  }
  if (data.status === 'sent') {
    setLoginError(data.message || '');
    el.loginSentHint.textContent = data.message || '验证码已发送，请查收短信后输入验证码。';
    showLoginStep('verify');
    el.loginCode.focus();
  }
}

function loadTencentCaptchaScript() {
  if (window.TencentCaptcha) return Promise.resolve();
  if (!captchaScriptPromise) {
    captchaScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://turing.captcha.qcloud.com/TJCaptcha.js';
      script.async = true;
      const timer = window.setTimeout(() => {
        script.remove();
        reject(new Error('人机验证脚本加载超时，请检查网络'));
      }, 15_000);
      script.onerror = () => {
        window.clearTimeout(timer);
        script.remove();
        reject(new Error('人机验证脚本加载失败，请检查网络'));
      };
      script.onload = () => {
        window.clearTimeout(timer);
        if (window.TencentCaptcha) resolve();
        else reject(new Error('人机验证组件初始化失败'));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      captchaScriptPromise = null;
      throw error;
    });
  }
  return captchaScriptPromise;
}

async function runTencentCaptcha() {
  if (!state.challengeId || !state.captchaAppId) return;
  if (Date.now() >= state.captchaExpiresAt) {
    setLoginError('登录会话已过期，请重新获取验证码');
    showLoginStep('begin');
    return;
  }
  el.launchCaptchaBtn.disabled = true;
  setLoginError('');
  try {
    await loadTencentCaptchaScript();
    const proof = await new Promise((resolve, reject) => {
      const instance = new window.TencentCaptcha(
        state.captchaAppId,
        (result) => {
          try {
            instance.destroy();
          } catch {
            /* ignore cleanup failure */
          }
          if (result.ret === 2) {
            resolve(null);
            return;
          }
          if (result.ret !== 0 || (result.errorCode !== undefined && result.errorCode !== 0)) {
            reject(new Error('人机验证未完成，请重试'));
            return;
          }
          if (typeof result.ticket !== 'string' || typeof result.randstr !== 'string') {
            reject(new Error('未获取到有效的验证凭据'));
            return;
          }
          resolve({ ticket: result.ticket, randstr: result.randstr });
        },
        { userLanguage: 'zh-cn' },
      );
      instance.show();
    });
    if (!proof) return;
    const next = await api('/api/login/captcha', {
      method: 'POST',
      body: JSON.stringify({
        challengeId: state.challengeId,
        ticket: proof.ticket,
        randstr: proof.randstr,
      }),
    });
    handleLoginStepResponse(next);
  } catch (error) {
    setLoginError(error.message);
  } finally {
    el.launchCaptchaBtn.disabled = false;
  }
}

el.refreshBtn.addEventListener('click', () => {
  clearBanner();
  void refreshOverview().catch((error) => showBanner(error.message, 'error'));
});

el.runAllBtn.addEventListener('click', () => void handleRunAll());
el.loadActivitiesBtn.addEventListener('click', () => void handleLoadActivities());

el.scheduleForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearBanner();
  el.saveScheduleBtn.disabled = true;
  try {
    await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        scheduleEnabled: el.scheduleEnabled.checked,
        scheduleTime: el.scheduleTime.value,
      }),
    });
    await refreshOverview();
    showBanner('定时任务设置已保存', 'success');
  } catch (error) {
    showBanner(error.message, 'error');
  } finally {
    el.saveScheduleBtn.disabled = false;
  }
});

el.openLoginBtn.addEventListener('click', openLoginModal);

el.closeLoginBtn.addEventListener('click', () => el.loginDialog.close());
el.cancelLoginBeginBtn.addEventListener('click', () => el.loginDialog.close());
el.restartLoginBtn.addEventListener('click', () => resetLoginModal());
el.restartCaptchaBtn.addEventListener('click', () => resetLoginModal());
el.loginDialog.addEventListener('close', () => resetLoginModal());
el.closeConfirmBtn.addEventListener('click', () => el.confirmDialog.close('cancel'));

el.loginBeginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoginError('');
  el.sendCodeBtn.disabled = true;
  try {
    const data = await api('/api/login/begin', {
      method: 'POST',
      body: JSON.stringify({ phone: el.loginPhone.value }),
    });
    handleLoginStepResponse(data);
  } catch (error) {
    setLoginError(error.message);
  } finally {
    el.sendCodeBtn.disabled = false;
  }
});

el.loginVerifyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoginError('');
  el.verifyCodeBtn.disabled = true;
  try {
    const data = await api('/api/login/verify', {
      method: 'POST',
      body: JSON.stringify({
        challengeId: state.challengeId,
        code: el.loginCode.value,
      }),
    });
    handleLoginStepResponse(data);
  } catch (error) {
    setLoginError(error.message);
  } finally {
    el.verifyCodeBtn.disabled = false;
  }
});

el.launchCaptchaBtn.addEventListener('click', () => void runTencentCaptcha());

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (event, dialog) => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };
  let pressedOutside = false;
  el.confirmDialog.addEventListener('pointerdown', (event) => {
    pressedOutside = outside(event, el.confirmDialog);
  });
  el.confirmDialog.addEventListener('pointerup', (event) => {
    if (pressedOutside && outside(event, el.confirmDialog)) el.confirmDialog.close('cancel');
  });
}

void refreshOverview().catch((error) => showBanner(error.message, 'error'));
window.setInterval(() => {
  if (document.visibilityState === 'visible') {
    void refreshOverview().catch(() => {});
  }
}, 30_000);
