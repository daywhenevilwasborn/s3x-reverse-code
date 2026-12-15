import { useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { cx } from '@renderer/lib/cx';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { useSwapIn } from '@renderer/lib/swap';
import { useArrival } from '@renderer/lib/use-changed';
import { ReverseSection, OutreachSection, NotificationsSection, FeedsSection } from './WorkSections';
import { AppSection, ThemeSection, AboutSection } from './AppSections';
import { AssistantSection, PersonaSection } from './AssistantSections';
import { SecretsSection, DataSection } from './DataSections';
import { TeamSection } from './TeamSection';
import { MechanicsSection } from './MechanicsSection';

const SECTIONS = ['reverse', 'mechanics', 'outreach', 'notifications', 'app', 'feeds', 'secrets', 'assistant', 'persona', 'theme', 'team', 'data', 'about'] as const;
type Section = (typeof SECTIONS)[number];

const RENDER: Record<Section, ComponentType> = {
  reverse: ReverseSection,
  mechanics: MechanicsSection,
  outreach: OutreachSection,
  notifications: NotificationsSection,
  app: AppSection,
  feeds: FeedsSection,
  secrets: SecretsSection,
  assistant: AssistantSection,
  persona: PersonaSection,
  theme: ThemeSection,
  team: TeamSection,
  data: DataSection,
  about: AboutSection,
};

function SettingsScreen({ params }: ScreenProps) {
  const [section, setSection] = useState<Section>('reverse');
  const modules = useApp((s) => s.modules);
  if (useArrival(params) && params.tab && (SECTIONS as readonly string[]).includes(params.tab)) setSection(params.tab as Section);
  const visible = SECTIONS.filter((s) => (s === 'persona' || s === 'assistant' ? modules.includes('system') : true));
  const Body = RENDER[section];
  // switching a section is animated like the main menu's («в настройках нет анимации»): the section comes in
  // from the side it lies on (lib/swap.ts) and the lit plate glides from the old item to the new one
  const mainRef = useRef<HTMLDivElement>(null);
  useSwapIn(mainRef, section, visible);
  const navRef = useRef<HTMLElement>(null);
  const [glide, setGlide] = useState<{ top: number; height: number; moved: boolean } | null>(null);
  useLayoutEffect(() => {
    const btn = navRef.current?.querySelector<HTMLElement>('.settings__item--active');
    if (btn) setGlide((g) => ({ top: btn.offsetTop, height: btn.offsetHeight, moved: g !== null }));
  }, [section, visible.length]);
  return (
    <div className="screen">
      <ScreenHeader title={ru.settings.title} />
      <div className="screen__body screen__body--flush">
        <div className="settings">
          <nav ref={navRef} className={cx('settings__nav', glide && 'settings__nav--glide')}>
            {glide && <span className={cx('settings__glide', glide.moved && 'settings__glide--moving')} style={{ top: glide.top, height: glide.height }} aria-hidden />}
            {visible.map((s) => (
              <button key={s} type="button" className={cx('settings__item', s === section && 'settings__item--active')} onClick={() => setSection(s)}>
                {ru.settings.sections[s]}
              </button>
            ))}
          </nav>
          <div className="settings__main" ref={mainRef}>
            <div key={section} className="settings__section">
              <h2 style={{ fontSize: 'var(--font-size-lg)' }}>{ru.settings.sections[section]}</h2>
              <Body />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default defineUi({
  id: 'settings',
  title: ru.nav.settings,
  sigil: 'spade',
  Screen: SettingsScreen,
  commands: () => [
    { id: 'settings:theme', title: ru.palette.theme, keywords: 'theme цвет', run: () => useNav.getState().go('settings', { tab: 'theme' }) },
    { id: 'settings:demo', title: ru.palette.demo, keywords: 'demo данные', run: () => useNav.getState().go('settings', { tab: 'data' }) },
  ],
});
