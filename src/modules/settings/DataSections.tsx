import { SECRET_KEYS } from '@shared/secrets';
import { Badge, Button, ConfirmButton, Panel } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { useQuery } from '@renderer/lib/use-query';
import { useApp } from '@renderer/store/app';
import { notify } from '@renderer/store/ui';
import { settingsApi, attempt, SecretRow } from './section-parts';

// Keys and data: the encrypted secrets; the data folder, backups (export, restore) and the demo data.

export function SecretsSection() {
  const secrets = useQuery(() => settingsApi.secrets(), [], ['settings']);
  if (!secrets.data) return null;
  return (
    <>
      <div className="dim mono">&gt; {ru.settings.secrets.intro}</div>
      {!secrets.data.available && <div className="warn mono">{ru.settings.secrets.unavailable}</div>}
      {SECRET_KEYS.map((key) => (
        <SecretRow key={key} name={key} set={secrets.data!.status[key]} />
      ))}
    </>
  );
}

export function DataSection() {
  const folder = useQuery(() => settingsApi.dataFolder(), [], ['settings']);
  const demo = useQuery(() => settingsApi.demoStatus(), [], ['*']);
  const restartRequired = useApp((s) => s.restartRequired);
  const requireRestart = () => useApp.getState().requireRestart();
  return (
    <>
      <Panel title={ru.settings.data.folder}>
        {folder.data && (
          <div className="stack">
            <div className="row">
              <span className="mono selectable">{folder.data.path}</span>
              <Badge>{folder.data.custom ? ru.settings.data.custom : ru.settings.data.byDefault}</Badge>
            </div>
            <div className="row">
              <Button onClick={() => attempt(() => settingsApi.openDataFolder())}>{ru.settings.data.open}</Button>
              <Button
                onClick={() =>
                  attempt(async () => {
                    const moved = await settingsApi.changeDataFolder();
                    if (!moved) return;
                    notify(ru.settings.data.moved(moved.path, moved.copied), 'ok');
                    requireRestart();
                  })
                }
              >
                {ru.settings.data.move}
              </Button>
              {folder.data.custom && (
                <Button
                  onClick={() =>
                    attempt(async () => {
                      await settingsApi.resetDataFolder();
                      requireRestart();
                    })
                  }
                >
                  {ru.settings.data.resetFolder}
                </Button>
              )}
            </div>
          </div>
        )}
      </Panel>
      <Panel title={ru.settings.data.backup}>
        <div className="stack">
          <div className="dim mono">&gt; {ru.settings.data.backupNote}</div>
          <div className="row">
            <Button
              onClick={() =>
                attempt(async () => {
                  const result = await settingsApi.exportBackup();
                  if (result) notify(ru.settings.data.exported(result.path), 'ok');
                })
              }
            >
              {ru.settings.data.exportBackup}
            </Button>
            <Button
              onClick={() =>
                attempt(async () => {
                  const result = await settingsApi.importBackup();
                  if (!result) return;
                  notify(ru.settings.data.restoreStaged, 'ok');
                  requireRestart();
                })
              }
            >
              {ru.settings.data.importBackup}
            </Button>
          </div>
        </div>
      </Panel>
      <Panel title={ru.settings.data.demo}>
        {demo.data && (
          <div className="row">
            <span className="mono">{ru.settings.data.demoState(demo.data.loaded, demo.data.records)}</span>
            {!demo.data.loaded ? (
              <Button variant="primary" onClick={() => attempt(async () => notify(ru.settings.data.demoLoaded((await settingsApi.loadDemo()).inserted), 'ok'))}>
                {ru.settings.data.loadDemo}
              </Button>
            ) : (
              <ConfirmButton small={false} onConfirm={() => attempt(async () => notify(ru.settings.data.demoRemoved((await settingsApi.removeDemo()).removed)))}>
                {ru.settings.data.removeDemo}
              </ConfirmButton>
            )}
          </div>
        )}
      </Panel>
      {restartRequired && (
        <div className="row">
          <span className="warn mono">{ru.settings.data.restartNeeded}</span>
          <Button variant="primary" onClick={() => attempt(() => settingsApi.relaunch())}>
            {ru.shell.restart}
          </Button>
        </div>
      )}
    </>
  );
}

