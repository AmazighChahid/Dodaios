import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { SettingsRow } from "@/views/settings/SettingsLayout";
import { useTwoTapRestart } from "./useTwoTapRestart";

/** "Restart" row of the Settings app group (hook in AppSettingsGroup.tsx). */
export function RestartRow() {
  const t = useT();
  const { onClick, label, restarting, armed } = useTwoTapRestart();

  return (
    <SettingsRow
      title={t("topbar.restart")}
      control={
        <Button
          size="sm"
          variant={armed ? "default" : "outline"}
          data-testid="settings-restart"
          data-armed={armed}
          disabled={restarting}
          onClick={onClick}
          aria-label={label}
        >
          <RotateCcw aria-hidden />
          {label}
        </Button>
      }
    />
  );
}
