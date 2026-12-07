import { invoke } from "@tauri-apps/api/core";
import { copyText } from "./api";

interface Environment {
  id: number;
  env_code: string;
  env_name: string;
  region: string;
}

interface EnvironmentLevel {
  env_level_name: string;
  envs: Environment[];
}

type Cache<T> = Map<string, { expires: number; request: Promise<T> }>;
const environments: Cache<EnvironmentLevel[]> = new Map();
const pods: Cache<string[]> = new Map();
const ttl = 5 * 60_000;

function cached<T>(cache: Cache<T>, key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.request;
  const entry = { expires: Infinity, request: load() };
  cache.set(key, entry);
  entry.request.then(() => { entry.expires = Date.now() + ttl; }, () => { entry.expires = 0; });
  return entry.request;
}

const dock = document.querySelector<HTMLElement>("#system-nodes-dock")!;
const trigger = dock.querySelector("button")!;
let currentService: string | undefined;
let heightPercent = Number(localStorage.getItem("system-nodes-height") ?? 45);
placeDock(heightPercent);

export function syncSystemNodes(service: string | undefined) {
  if (service === currentService) return;
  currentService = service;
  dock.hidden = service === undefined;
  const panel = dock.querySelector(".system-nodes");
  if (!panel) return;
  if (service !== undefined) panel.replaceWith(createNodesPanel(service));
  else {
    panel.remove();
    trigger.setAttribute("aria-expanded", "false");
  }
}

function placeDock(percent: number) {
  heightPercent = Math.max(0, Math.min(100, percent));
  dock.style.setProperty("--nodes-height", `${heightPercent}vh`);
  dock.classList.toggle("align-bottom", heightPercent > 50);
}

let dragged = false;
trigger.onpointerdown = (event) => {
  if (event.button !== 0) return;
  const start = event.clientY;
  const offset = start - dock.getBoundingClientRect().top;
  dragged = false;
  trigger.setPointerCapture(event.pointerId);
  trigger.onpointermove = (move) => {
    if (!dragged && Math.abs(move.clientY - start) < 4) return;
    dragged = true;
    placeDock((move.clientY - offset) / window.innerHeight * 100);
  };
};
trigger.onlostpointercapture = () => {
  trigger.onpointermove = null;
  if (dragged) localStorage.setItem("system-nodes-height", String(heightPercent));
};
trigger.onclick = (event) => {
  if ((dragged && event.detail > 0) || currentService === undefined) return;
  const panel = dock.querySelector(".system-nodes");
  trigger.setAttribute("aria-expanded", String(!panel));
  if (panel) panel.remove();
  else dock.append(createNodesPanel(currentService));
};

export function systemNodesSettings() {
  const details = document.createElement("details");
  details.innerHTML = "<summary>OnePaaS 全局配置</summary>";
  details.ontoggle = () => {
    details.querySelector("form")?.remove();
    if (details.open) details.append(configForm(() => { details.open = false; }));
  };
  return details;
}

function configForm(onSaved?: () => void) {
  const form = document.createElement("form");
  form.className = "onepaas-form";
  form.innerHTML = `
      <label>Host<input name="host" type="url" required placeholder="https://…"></label>
      <label>Onepaas-Api-Access-Token<input name="token" type="password" required autocomplete="off"></label>
      <button class="ghost">保存全局配置</button>`;
  const hostInput = form.elements.namedItem("host") as HTMLInputElement;
  const tokenInput = form.elements.namedItem("token") as HTMLInputElement;
  hostInput.value = localStorage.getItem("system-nodes-host") ?? "";
  tokenInput.value = localStorage.getItem("system-nodes-token") ?? "";
  form.onsubmit = (event) => {
    event.preventDefault();
    const nextHost = hostInput.value.trim().replace(/\/+$/, "");
    const nextToken = tokenInput.value.trim();
    if (!nextToken) { tokenInput.focus(); return; }
    localStorage.setItem("system-nodes-host", nextHost);
    localStorage.setItem("system-nodes-token", nextToken);
    environments.clear();
    pods.clear();
    const panel = document.querySelector<HTMLElement>(".system-nodes");
    if (panel) panel.replaceWith(createNodesPanel(panel.dataset.service!));
    onSaved?.();
  };
  return form;
}

function createNodesPanel(service: string) {
  const panel = document.createElement("section");
  panel.className = "system-nodes";
  panel.dataset.service = service;
  panel.setAttribute("aria-label", `${service} 平台节点`);
  const heading = document.createElement("strong");
  heading.textContent = service;
  panel.append(heading);
  const host = localStorage.getItem("system-nodes-host");
  const token = localStorage.getItem("system-nodes-token");
  if (!host || !token) {
    const title = document.createElement("strong");
    title.textContent = "首次使用，请保存 OnePaaS 全局配置";
    panel.append(title, configForm());
  } else {
    const view = document.createElement("div");
    view.setAttribute("aria-live", "polite");
    panel.append(view);
    showPartitions(view, { host, token, service });
  }
  return panel;
}

function showPartitions(view: HTMLElement, config: { host: string; token: string; service: string }) {
  const { service } = config;
  view.textContent = "正在获取环境分区…";
  cached(environments, service, () => invoke<EnvironmentLevel[]>("system_node_envs", config))
    .then((levels) => {
      const partitions = levels.flatMap(level => level.envs);
      if (!partitions.length) { view.textContent = "该服务没有可选分区。"; return; }
      view.innerHTML = `<label>分区<select><option value="">请选择分区</option></select></label><div class="node-result"></div>`;
      const select = view.querySelector("select")!;
      const result = view.querySelector(".node-result")!;
      for (const level of levels) {
        if (!level.envs.length) continue;
        const group = document.createElement("optgroup");
        group.label = level.env_level_name;
        for (const env of level.envs) group.append(new Option(`${env.env_name} (${env.env_code})`, String(env.id)));
        select.append(group);
      }
      select.onchange = () => {
        const output = document.createElement("div");
        result.replaceChildren(output);
        if (!select.value) return;
        const env = partitions.find(partition => String(partition.id) === select.value)!;
        output.textContent = "正在获取节点 IP…";
        const key = JSON.stringify([service, env.region, env.env_code, env.id]);
        cached(pods, key, () => invoke<string[]>("system_node_ips", { ...config, env }))
          .then((ips) => showIps(output, ips))
          .catch((error) => { output.textContent = `获取节点失败：${error}`; });
      };
    }).catch((error) => { view.textContent = `获取环境失败：${error}`; });
}

function showIps(output: HTMLElement, ips: string[]) {
  if (!ips.length) { output.textContent = "该分区没有 Pod IP。"; return; }
  const list = document.createElement("ul");
  for (const ip of ips) {
    const item = document.createElement("li");
    const address = document.createElement("code");
    address.textContent = ip;
    const copy = copyButton("复制", ip);
    copy.setAttribute("aria-label", `复制 ${ip}`);
    item.append(address, copy);
    list.append(item);
  }
  output.replaceChildren(list, copyButton(`复制全部 IP（${ips.length}）`, ips.join("\n")));
}

function copyButton(label: string, text: string) {
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "ghost";
  copy.textContent = label;
  copy.onclick = async () => {
    await copyText(text);
    copy.textContent = "已复制";
    window.setTimeout(() => { copy.textContent = label; }, 1500);
  };
  return copy;
}
