import { type ReactNode } from "react";

export type ChatModel = {
  id: string;
  name: string;
  description: string;
  icon?: ReactNode;
};

export const defaultModels: ChatModel[] = [];

export type ChatComposerLabels = {
  placeholder: string;
  attach: string;
  requestApproval: string;
  unrestricted: string;
  connectApps: string;
  selectProject: string;
  voice: string;
  send: string;
  discard: string;
  use: string;
  model: string;
  connecting: string;
  connected: string;
  approving: string;
  approved: string;
  recording: string;
  recorded: string;
  discarded: string;
  modelPicked: string;
};

export const zhLabels: ChatComposerLabels = {
  placeholder: "输入消息…", attach: "添加附件", requestApproval: "请求授权", unrestricted: "已授权",
  connectApps: "连接应用", selectProject: "选择项目", voice: "查看语音转写", send: "发送消息",
  discard: "放弃转写", use: "使用转写", model: "选择模型", connecting: "正在连接应用",
  connected: "应用已连接", approving: "正在请求授权", approved: "授权成功",
  recording: "正在显示语音转写", recorded: "已添加转写内容", discarded: "已放弃转写", modelPicked: "已选择",
};

export const faLabels: ChatComposerLabels = {
  placeholder: "از اینجا شروع کن…",
  attach: "افزودن پیوست",
  requestApproval: "درخواست تأیید",
  unrestricted: "دسترسی نامحدود",
  connectApps: "اتصال برنامه‌ها",
  selectProject: "انتخاب پروژه",
  voice: "ورودی صوتی",
  send: "ارسال پیام",
  discard: "دور انداختن ضبط",
  use: "استفاده از ضبط",
  model: "انتخاب مدل",
  connecting: "در حال اتصال برنامه‌ها",
  connected: "برنامه‌ها وصل شد؛ یک پروژه انتخاب کن",
  approving: "در حال درخواست تأیید",
  approved: "دسترسی نامحدود فعال شد",
  recording: "در حال ضبط صدا",
  recorded: "متن ضبط‌شده اضافه شد",
  discarded: "ضبط دور انداخته شد",
  modelPicked: "مدل انتخاب شد:",
};

export const enLabels: ChatComposerLabels = {
  placeholder: "Start by typing...",
  attach: "Add attachment",
  requestApproval: "Request approval",
  unrestricted: "Unrestricted access",
  connectApps: "Connect apps",
  selectProject: "Select a project",
  voice: "Voice input",
  send: "Send message",
  discard: "Discard recording",
  use: "Use recording",
  model: "Choose model",
  connecting: "Connecting apps",
  connected: "Apps connected, select a project",
  approving: "Requesting approval",
  approved: "Unrestricted access granted",
  recording: "Recording",
  recorded: "Transcript added",
  discarded: "Recording discarded",
  modelPicked: "Model selected:",
};

export type ChatComposerProps = {
  placeholder?: string;
  models?: ChatModel[];
  loadMs?: number;
  dictation?: string;
  labels?: Partial<ChatComposerLabels>;
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  onSend?: (message: string, details: { model: string }) => void;
  onModelChange?: (model: ChatModel) => void;
  onAttach?: () => void;
  onConnectApps?: () => Promise<boolean> | boolean;
  onRequestApproval?: () => Promise<boolean> | boolean;
  onSelectProject?: () => void;
  simple?: boolean;
  maxLength?: number;
  className?: string;
};
