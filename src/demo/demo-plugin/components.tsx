import { useTranslation } from "@/app-api";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { useConfirm } from "@/components/surface/surface-scope";
import { resetDemo } from "../backend/store";

export function LoginHint() {
  const { t } = useTranslation();
  return <Card className="text-small text-fg-dim">{t("loginHint")}</Card>;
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
      <Card
        title={t("aboutTitle")}
        actions={
          <Button asChild>
            <a
              href="https://github.com/Termix-SSH/Termix"
              target="_blank"
              rel="noreferrer"
            >
              {t("getTermix")}
            </a>
          </Button>
        }
      >
        <p className="text-small text-fg-dim">{t("aboutDescription")}</p>
      </Card>
      <Card
        title={t("resetTitle")}
        actions={
          <Button variant="danger" onClick={() => void reset()}>
            {t("resetButton")}
          </Button>
        }
      >
        <p className="text-small text-fg-dim">{t("resetDescription")}</p>
      </Card>
    </div>
  );
}
