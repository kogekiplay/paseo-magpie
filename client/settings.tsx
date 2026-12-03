import { useEffect, useRef, useState } from "react";
import type { TextInput as NativeTextInput } from "react-native";
import { defineTranslations, useRpc, useTranslation, type PluginClientContext, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ExternalLink, SettingsAction, SettingsCard, SettingsRow, SettingsSection, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { defaultGatewayUrl, gatewayKey, gatewayUrlSetting, readGatewaySettings, saveGatewaySettings, type GatewayStatus } from "../shared/gateway-settings.ts";

const messages = defineTranslations({
  resources: {
    en: {
      connection: "Magpie gateway",
      address: "Gateway address",
      addressHint: "Use an HTTP or HTTPS address reachable from the Paseo host. Leave blank to use the host configuration or the local default.",
      key: "Gateway API key",
      savedKey: "Saved key",
      savedKeyHint: "Remove the key stored in Paseo settings for this host.",
      keyPlaceholder: "Enter API key",
      replaceKey: "Enter a new API key",
      keyNone: "Leave blank if this gateway allows access without a key.",
      keySaved: "A key is saved on this Paseo host. Leave blank to keep it.",
      keyHost: "Using the key from the Paseo host configuration.",
      keyEnvironment: "The key is managed by PASEO_MAGPIE_API_KEY on this host.",
      keyOtherGateway: "The saved key applies to a different gateway address.",
      keyCleared: "Saving will remove the key saved here.",
      clearKey: "Remove saved key",
      undoClear: "Undo removal",
      invalidKey: "Enter printable ASCII characters without spaces or line breaks.",
      configuredByEnv: "PASEO_MAGPIE_URL on the daemon sets the active address.",
      loading: "Reading host settings…",
      readError: "Could not read the gateway settings.",
      retry: "Retry",
      invalidUrl: "Enter an HTTP or HTTPS URL without credentials, a query, or a fragment.",
      apply: "Apply gateway settings",
      save: "Save",
      saving: "Saving…",
      saved: "Saved. Open usage views will refresh automatically.",
      failed: "Could not save the gateway settings. Try again.",
      changed: "Another client changed these settings. Load the current value before editing again.",
      loadCurrent: "Load current value",
      section: "Codex reply routing",
      dependency: "Magpie Paseo Bridge",
      hint: "Install version 0.1.2 or newer on the same Mac or Linux computer as the Paseo daemon to see each recorded Codex request's route.",
      guide: "Plugin installation guide",
      guideUrl: "https://github.com/kogekiplay/magpie-paseo-bridge#installation",
    },
    "zh-CN": {
      connection: "Magpie 网关",
      address: "网关地址",
      addressHint: "填写 Paseo 主机可访问的 HTTP 或 HTTPS 地址。留空使用主机配置，未配置时连接本机网关。",
      key: "网关密钥",
      savedKey: "已保存的密钥",
      savedKeyHint: "清除在此 Paseo 设置中保存的密钥。",
      keyPlaceholder: "输入网关密钥",
      replaceKey: "输入新密钥",
      keyNone: "网关允许免密访问时可留空。",
      keySaved: "密钥已保存在此 Paseo 主机。留空保留已有密钥。",
      keyHost: "正在使用 Paseo 主机配置中的密钥。",
      keyEnvironment: "密钥由主机的 PASEO_MAGPIE_API_KEY 管理。",
      keyOtherGateway: "已保存的密钥用于另一个网关地址。",
      keyCleared: "保存后会清除在此录入的密钥。",
      clearKey: "清除已保存的密钥",
      undoClear: "撤销清除",
      invalidKey: "密钥须为可见 ASCII 字符，且不能含空格或换行。",
      configuredByEnv: "当前地址由守护进程的 PASEO_MAGPIE_URL 指定。",
      loading: "正在读取主机设置…",
      readError: "无法读取网关设置。",
      retry: "重试",
      invalidUrl: "请填写 HTTP 或 HTTPS 地址，地址中不可包含凭据、查询参数或片段。",
      apply: "应用网关设置",
      save: "保存",
      saving: "保存中…",
      saved: "已保存，已打开的用量页将自动刷新。",
      failed: "无法保存网关设置，请重试。",
      changed: "其他客户端已修改设置。请先载入当前值，再重新编辑。",
      loadCurrent: "载入当前值",
      section: "Codex 回复路由",
      dependency: "Magpie Paseo Bridge",
      hint: "在与 Paseo 守护进程同机运行的 Magpie 中安装 0.1.2 或更新版本，即可逐次查看 Codex 已记录请求的实际路由。支持 macOS 和 Linux。",
      guide: "插件安装指南",
      guideUrl: "https://github.com/kogekiplay/magpie-paseo-bridge/blob/main/README.zh-CN.md#安装",
    },
  },
});

const keyHints = { none: "keyNone", saved: "keySaved", host: "keyHost", environment: "keyEnvironment" } as const;

function GatewaySettings({ theme, layout }: Pick<PluginSurfaceProps, "theme" | "layout">) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const read = useRpc(readGatewaySettings);
  const save = useRpc(saveGatewaySettings);
  const addressRef = useRef<NativeTextInput>(null);
  const keyRef = useRef<NativeTextInput>(null);
  const [settings, setSettings] = useState<GatewayStatus | "error">();
  const [attempt, setAttempt] = useState(0);
  const [address, setAddress] = useState<string>();
  const [key, setKey] = useState("");
  const [clear, setClear] = useState(false);
  const [saving, setSaving] = useState(false);
  const [focusedField, setFocusedField] = useState<"address" | "key" | null>(null);
  const [feedback, setFeedback] = useState<"saved" | "failed" | "invalidUrl" | "invalidKey" | "changed" | "keyEnvironment">();

  useEffect(() => {
    let current = true;
    void read({}).then((value) => {
      if (current) setSettings(value);
    }, () => {
      if (current) setSettings("error");
    });
    return () => { current = false; };
  }, [read, attempt]);

  function resetDraft() {
    setAddress(undefined);
    setKey("");
    setClear(false);
  }

  function reload() {
    resetDraft();
    setFeedback(undefined);
    setSettings(undefined);
    setAttempt((value) => value + 1);
  }

  let rows;
  if (settings === "error") {
    rows = <SettingsAction label={t("address")} hint={t("readError")} actionLabel={t("retry")} onPress={reload} />;
  } else if (!settings) {
    rows = <SettingsRow label={t("address")} hint={t("loading")} />;
  } else {
    const text = address ?? settings.url;
    const addressChanged = text.trim() !== settings.url;
    const keyLocked = settings.keySource === "environment" && !addressChanged;
    const keyHint = clear ? "keyCleared"
      : (addressChanged || settings.keySource === "none") && settings.hasSavedKey ? "keyOtherGateway"
      : addressChanged ? "keyNone" : keyHints[settings.keySource];
    const hasChanges = addressChanged || Boolean(key.trim()) || clear;
    const baseInputStyle = {
      width: layout.compact ? ("100%" as const) : 320, maxWidth: "100%" as const, minHeight: 36, paddingHorizontal: 10,
      color: theme.colors.foreground, backgroundColor: theme.colors.surface1,
      borderWidth: 1, borderRadius: 8, fontSize: 14,
    };
    const addressError = feedback === "invalidUrl";
    const keyError = feedback === "invalidKey" || feedback === "keyEnvironment";
    const apply = async () => {
      if (saving || !hasChanges) return;
      const url = gatewayUrlSetting.safeParse(text);
      if (!url.success) {
        setFeedback("invalidUrl");
        addressRef.current?.focus();
        return;
      }
      const secret = key.trim() ? gatewayKey.safeParse(key) : undefined;
      if (secret && !secret.success) {
        setFeedback("invalidKey");
        keyRef.current?.focus();
        return;
      }
      setSaving(true);
      setFeedback(undefined);
      try {
        const result = await save({ url: url.data, revision: settings.revision, apiKey: clear ? null : secret?.data });
        if (result.status === "saved") {
          setSettings(result.settings);
          resetDraft();
          setFeedback("saved");
          toast?.show(t("saved"), { variant: "success" });
        } else {
          setFeedback(result.status === "managed" ? "keyEnvironment" : "changed");
        }
      } catch {
        setFeedback("failed");
      } finally {
        setSaving(false);
      }
    };
    rows = [
      <SettingsRow key="address" testID="magpie-gateway-url"
        label={t("address")} hint={t(settings.environmentOverride ? "configuredByEnv" : "addressHint")}
        error={addressError ? t("invalidUrl") : undefined}>
        <TextInput ref={addressRef} accessibilityLabel={t("address")} value={text}
          editable={!settings.environmentOverride && !saving} placeholder={defaultGatewayUrl}
          placeholderTextColor={theme.colors.foregroundMuted} autoCapitalize="none" autoCorrect={false}
          keyboardType="url" returnKeyType={keyLocked ? "done" : "next"} maxLength={2048}
          onFocus={() => setFocusedField("address")}
          onBlur={() => setFocusedField((current) => current === "address" ? null : current)}
          onSubmitEditing={() => {
            if (!keyLocked) keyRef.current?.focus();
            else void apply();
          }}
          style={{
            ...baseInputStyle,
            borderColor: addressError ? theme.colors.statusDanger
              : focusedField === "address" ? theme.colors.accent : theme.colors.border,
          }}
          onChangeText={(value) => { setAddress(value); setFeedback(undefined); }} />
      </SettingsRow>,
      <SettingsRow key="key" testID="magpie-gateway-key" label={t("key")} hint={t(keyHint)}
        error={keyError ? t(feedback) : undefined}>
        <TextInput ref={keyRef} accessibilityLabel={t("key")} value={key} secureTextEntry autoComplete="off"
          editable={!keyLocked && !saving} placeholder={t(settings.keySource === "saved" && !addressChanged ? "replaceKey" : "keyPlaceholder")}
          placeholderTextColor={theme.colors.foregroundMuted} autoCapitalize="none" autoCorrect={false}
          returnKeyType="done" maxLength={4096}
          onFocus={() => setFocusedField("key")}
          onBlur={() => setFocusedField((current) => current === "key" ? null : current)}
          onSubmitEditing={() => { void apply(); }}
          style={{
            ...baseInputStyle,
            borderColor: keyError ? theme.colors.statusDanger
              : focusedField === "key" ? theme.colors.accent : theme.colors.border,
          }}
          onChangeText={(value) => { setKey(value); setClear(false); setFeedback(undefined); }} />
      </SettingsRow>,
      settings.hasSavedKey && !key.trim() ? (
        <SettingsAction key="clear" testID="magpie-gateway-clear" label={t("savedKey")} hint={t("savedKeyHint")}
          actionLabel={t(clear ? "undoClear" : "clearKey")}
          disabled={saving} onPress={() => { setClear(!clear); setFeedback(undefined); }} />
      ) : null,
      feedback === "changed" ? (
        <SettingsAction key="action" label={t("apply")} hint={t("changed")} actionLabel={t("loadCurrent")} onPress={reload} />
      ) : (
        <SettingsAction key="action" testID="magpie-gateway-save" label={t("apply")} hint={feedback === "saved" ? t(feedback) : undefined}
          error={feedback === "failed" ? t(feedback) : undefined} actionLabel={t(saving ? "saving" : "save")}
          disabled={saving || !hasChanges} onPress={() => { void apply(); }} />
      ),
    ];
  }

  return <SettingsSection title={t("connection")}><SettingsCard>{rows}</SettingsCard></SettingsSection>;
}

function MagpieSettings({ host, theme, layout }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  return (
    <>
      <GatewaySettings key={host.id} theme={theme} layout={layout} />
      <SettingsSection title={t("section")}>
        <SettingsCard>
          <SettingsRow label={t("dependency")} hint={t("hint")}>
            <ExternalLink href={t("guideUrl")}>{t("guide")}</ExternalLink>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

export function contributeSettings(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "reply-routing", title: messages.message("connection"), icon: "Settings", Component: MagpieSettings,
  });
}
