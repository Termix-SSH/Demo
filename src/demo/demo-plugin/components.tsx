import { useTranslation } from "@/app-api";
import { Button } from "@/components/button";
import { kit } from "@/components/kit-looks";
import { useConfirm } from "@/components/surface/surface-scope";
import { resetDemo } from "../backend/store";

export function LoginHint() {
  const { t } = useTranslation();
  return (
    <p className={`p-2 text-small text-fg-dim ${kit.lineBox}`}>
      {t("loginHint")}
    </p>
  );
}

export function ResetSetting() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const reset = async () => {
    const ok = await confirm({
      title: t("resetConfirmTitle"),
      description: t("resetConfirmDescription"),
      confirmLabel: t("resetButton"),
      destructive: true,
    });
    if (ok) resetDemo();
  };
  return (
    <div className="flex flex-col gap-2">
      <div className={`flex flex-col gap-2 p-2 ${kit.lineBox}`}>
        <span className="text-small font-strong">{t("aboutTitle")}</span>
        <span className="text-small text-fg-dim">{t("aboutDescription")}</span>
        <div>
          <Button asChild>
            <a
              href="https://github.com/Termix-SSH/Termix"
              target="_blank"
              rel="noreferrer"
            >
              {t("getTermix")}
            </a>
          </Button>
        </div>
      </div>
      <div className={`flex flex-col gap-2 p-2 ${kit.lineBox}`}>
        <span className="text-small font-strong">{t("resetTitle")}</span>
        <span className="text-small text-fg-dim">{t("resetDescription")}</span>
        <div>
          <Button variant="danger" onClick={() => void reset()}>
            {t("resetButton")}
          </Button>
        </div>
      </div>
    </div>
  );
}
