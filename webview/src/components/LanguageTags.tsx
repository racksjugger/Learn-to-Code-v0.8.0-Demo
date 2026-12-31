import { languageInfo, languageName } from '../../../shared/languages';

// Built into the page as data addresses, which its Content Security Policy allows.
const LOGOS = import.meta.glob<string>('../logos/*.svg', { eager: true, query: '?inline', import: 'default' });
const SHOWN = 3;

/** A lesson's languages on its card, each with its logo when there is one, then "+1" for the rest. */
export function LanguageTags({ languages }: { languages: string[] }) {
  const more = languages.slice(SHOWN);
  return (
    <>
      {languages.slice(0, SHOWN).map((language) => (
        <LanguageTag key={language} language={language} />
      ))}
      {more.length > 0 && (
        <span className="kind-tag language" title={more.map(languageName).join(', ')}>
          +{more.length}
        </span>
      )}
    </>
  );
}

/** One language's name, with its logo to the left; a language that has none shows only its name. */
function LanguageTag({ language }: { language: string }) {
  const id = languageInfo(language)?.id;
  const logo = LOGOS[`../logos/${id}.svg`];
  return (
    <span className="kind-tag language">
      {logo && <img className={`logo ${id}`} src={logo} alt="" />}
      {languageName(language)}
    </span>
  );
}
