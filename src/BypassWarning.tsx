import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

type Props = {
  waitMs: number;
  onCancel: () => void;
  onConfirm: (acknowledged: boolean) => void;
};

export function BypassWarning({ waitMs, onCancel, onConfirm }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [remaining, setRemaining] = useState(waitMs);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    const deadline = performance.now() + waitMs;
    const update = () => setRemaining(Math.max(0, deadline - performance.now()));
    const interval = window.setInterval(update, 100);
    return () => {
      window.clearInterval(interval);
      dialog.close();
    };
  }, [waitMs]);

  const canConfirm = remaining === 0 && acknowledged;

  return (
    <dialog
      ref={dialogRef}
      className="bypass-warning"
      aria-labelledby="bypass-warning-title"
      aria-describedby="bypass-warning-description"
      onCancel={event => event.preventDefault()}
    >
      <header className="settings-header">
        <h2 id="bypass-warning-title">Предупреждение безопасности</h2>
        <button type="button" className="modal-close" aria-label="Отменить включение Bypass" onClick={onCancel}>
          <Icon name="clear" size={18} />
        </button>
      </header>
      <div className="bypass-warning-content">
        <strong className="bypass-warning-emphasis">ExecutionPolicy Bypass</strong>
        <div id="bypass-warning-description">
          <p>PowerShell будет запускать сценарии без собственных предупреждений и ограничений политики выполнения, если это разрешено групповыми политиками Windows.</p>
          <p>Запускайте только доверенные сценарии. Вредоносный скрипт может изменить или удалить ваши файлы и получить доступ к данным с правами текущего пользователя.</p>
          <p>Режим действует до закрытия PS Workbench или ручного отключения. Уже открытые внешние консоли сохраняют свою политику. Встроенная сессия PowerShell завершится. Её переменные будут потеряны.</p>
        </div>
        <label className="bypass-acknowledgment">
          <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />
          <span>Я ознакомился с предупреждением и понимаю риски.</span>
        </label>
        <footer className="bypass-warning-footer">
          <small>{remaining > 0 ? "Подтверждение через " + Math.ceil(remaining / 1000) + " с" : acknowledged ? "Можно подтвердить включение." : "Отметьте ознакомление с предупреждением."}</small>
          <button type="button" className="bypass-action" disabled={!canConfirm} onClick={() => {
            if (canConfirm) onConfirm(acknowledged);
          }}>
            Включить Bypass
          </button>
        </footer>
      </div>
    </dialog>
  );
}
