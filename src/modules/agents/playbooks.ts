import raw from '../../../resources/playbooks.md?raw';

/** `## name` sections of resources/playbooks.md: short working methods an agent carries into its brief. */
const SECTIONS: Map<string, string> = (() => {
  const out = new Map<string, string>();
  for (const part of raw.split(/^## /m).slice(1)) {
    const nl = part.indexOf('\n');
    out.set(part.slice(0, nl).trim(), part.slice(nl + 1).trim());
  }
  return out;
})();

export const playbookNames = (): string[] => [...SECTIONS.keys()];
export const playbookText = (name: string): string | null => SECTIONS.get(name) ?? null;

/** When a playbook is relevant to the words of a task. */
const TRIGGERS: Record<string, RegExp> = {
  'business-brief': /сайт|лендинг|страниц|демо|оферт|клиент|собра|макет/i,
  verification: /готов|провер|тест|аудит|сводк/i,
  'cold-email': /письм|лид|оферт|рассыл/i,
  'seo-audit': /seo|сайт|демо|качеств|индекс/i,
  'conversion-review': /конверс|страниц|форм|демо|ревью|экран/i,
  'grounded-citations': /источник|исследов|конкурент|референс|библиот|аудит/i,
  'threat-model': /безопас|аудит|уязв|owasp|ключ|секрет/i,
  'web-app-qa': /qa|провер|тест|ревью|качеств/i,
  'pricing-strategy': /цен|оферт|прайс|пакет|стратег|записк/i,
  'customer-research': /клиент|лид|ответ|боль|исследов|заказ/i,
  'competitor-monitor': /конкурент|мониторинг|новост/i,
  'crew-handoff': /передат|поручи|раздай|задач/i,
  'spend-aware': /лимит|движк|бюджет|токен/i,
  'decision-questionnaire': /вопрос|уточн|не хватает/i,
  'weekly-review': /недел|записк|разбор|стратег/i,
  'daily-briefing': /сводк|утр|ежедневн/i,
  'publish-site': /деплой|выкладк|публик|сайт/i,
  'approval-loop': /письм|отправ|рассылк|оферт|утверд|одобр/i,
  'agent-security': /безопас|аудит|ключ|секрет|инструмент|агент/i,
  'adversarial-review': /провер|черновик|границ|письм|публик/i,
  'silent-failures': /ошибк|аудит|качеств|код|провер/i,
  'brand-voice': /стиль|голос|текст|письм|пост|сценар|рилс/i,
  'result-rubric': /оцен|результат|ревью|качеств|аудит/i,
  'cost-routing': /лимит|движк|бюджет|токен|стоимост/i,
  council: /решени|выбор|стоит ли|что лучше|развилк/i,
};

/** Up to `max` playbooks from the agent's own list: the ones whose words appear in the task first; the first on the list otherwise. */
export function pickPlaybooks(names: readonly string[], taskText: string, max = 2): { name: string; text: string }[] {
  const have = names.filter((n) => SECTIONS.has(n));
  const hit = have.filter((n) => TRIGGERS[n]?.test(taskText));
  const chosen = (hit.length ? hit : have.slice(0, 1)).slice(0, max);
  return chosen.map((name) => ({ name, text: SECTIONS.get(name)! }));
}
