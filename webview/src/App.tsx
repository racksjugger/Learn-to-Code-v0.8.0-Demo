import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Lesson, Step } from '../../shared/lesson';
import { validTheme, type BuildStatus, type Dialog, type ErrorAction, type HomeData, type InstallState, type SetupItem, type Theme, type ToWebview } from '../../shared/messages';
import { jumpTo, passStep, projectProgress, recordHint, recordShown, recordTry, toSkipped, type Progress, type ProjectProgress, type QuestionSettings } from '../../shared/progress';
import { DialogLayer } from './components/Dialog';
import { Building } from './screens/Building';
import { Complete } from './screens/Complete';
import { ErrorScreen } from './screens/ErrorScreen';
import { Home } from './screens/Home';
import { Intro } from './screens/Intro';
import { LessonScreen } from './screens/LessonScreen';
import { ModelError } from './screens/ModelError';
import { send } from './vscode';

export type View =
  | { screen: 'loading' }
  // link and scrollTo: a new object per message, so the same link or scroll applies again
  | { screen: 'home'; data: HomeData; link?: { value: string }; scrollTo?: { value: 'continue' } }
  | { screen: 'building'; status: BuildStatus }
  | { screen: 'error'; title?: string; message: string; details?: string; actions: ErrorAction[] }
  | { screen: 'modelError'; model: string; reason: string; fallback?: string }
  | { screen: 'intro'; lesson: Lesson; note?: string; settings?: QuestionSettings }
  | { screen: 'lesson'; lesson: Lesson; progress: Progress }
  | { screen: 'complete'; lesson: Lesson; progress: Progress; projectId: string };

/** Root component: switches screens as messages arrive from the extension and as the learner moves through steps. */
export function App() {
  const [view, setView] = useState<View>({ screen: 'loading' });
  const newest = useRef(view); // the same, but already the next one while React draws it, or while a step says “Correct!”
  const [dialogs, setDialogs] = useState<Dialog[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [background, setBackground] = useState<BuildStatus | undefined>();
  const [setup, setSetup] = useState<SetupItem[]>();
  const [install, setInstall] = useState<InstallState>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [theme, setTheme] = useState(() => validTheme(document.documentElement.dataset.theme)); // the panel's page comes with the one from the settings
  const activeSeconds = useActiveSeconds(view.screen === 'lesson');
  const link = useRef(''); // what's in Home's link box: a build that fails or is cancelled gives it back
  // A new screen starts at its top. Before the screen's own effects, so that Home can scroll to Continue Lesson.
  useLayoutEffect(() => {
    window.scrollTo(0, 0); // in new versions of VS Code it returns a promise, which React would call
  }, [view.screen]);

  useLayoutEffect(() => void (document.documentElement.dataset.theme = theme), [theme]); // styles.css has its colors

  // While a popup is open, nothing behind it can be reached; after it, the focus goes back to where it was.
  const popup = dialogs.length > 0;
  useLayoutEffect(() => {
    if (!popup) return;
    const before = document.activeElement;
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [popup]);

  /** Shows a screen, or the same one with something changed. */
  const go = useCallback((next: View) => {
    newest.current = next;
    setView(next);
  }, []);

  useEffect(() => {
    const onMessage = ({ data: m }: MessageEvent<ToWebview>) => {
      const now = newest.current;
      switch (m.type) {
        case 'home':
          setBackground(undefined);
          return go({ screen: 'home', data: m.data, link: m.url === undefined ? undefined : { value: m.url }, scrollTo: m.scrollTo && { value: m.scrollTo } });
        case 'setup':
          return setSetup(m.items);
        case 'install':
          return setInstall(m.state);
        case 'progress':
          if (m.status.background) return setBackground(m.status);
          return go({ screen: 'building', status: m.status });
        case 'intro':
          link.current = '';
          setPending(m.pending ?? []);
          return go({ screen: 'intro', lesson: m.lesson, note: m.note, settings: m.settings });
        case 'lesson':
          setPending(m.pending ?? []);
          return go(lessonView(m.lesson, m.progress));
        case 'lessonUpdated':
          setPending(m.pending);
          if (!m.pending.length) setBackground(undefined);
          return 'lesson' in now && now.lesson.id === m.lesson.id ? go({ ...now, lesson: m.lesson }) : undefined;
        case 'error':
          return go({ screen: 'error', title: m.title, message: m.message, details: m.details, actions: m.actions });
        case 'modelError':
          return go({ screen: 'modelError', model: m.model, reason: m.reason, fallback: m.fallback });
        case 'modelChecked':
          return now.screen === 'home' ? go({ ...now, data: { ...now.data, checkedModels: { ...now.data.checkedModels, [m.model]: m.fullName } } }) : undefined;
        case 'dialog':
          return setDialogs((d) => [...d.filter((x) => x.id !== m.dialog.id), m.dialog]);
        case 'closeDialog':
          return setDialogs((d) => d.filter((x) => x.id !== m.id));
        case 'preview':
          return setPreviewOpen(m.open);
        case 'theme':
          return setTheme(m.theme);
      }
    };
    window.addEventListener('message', onMessage);
    send({ type: 'ready' });
    if (import.meta.env.DEV) Object.assign(window, { __setView: go });
    return () => window.removeEventListener('message', onMessage);
  }, [go]);

  /** Changes the theme, at once, and in VS Code's settings. */
  const pickTheme = useCallback((next: Theme) => {
    setTheme(next);
    send({ type: 'setTheme', theme: next });
  }, []);

  /** Answers a popup and closes it. */
  const answer = useCallback((id: string, choice: string, checked?: boolean) => {
    setDialogs((d) => d.filter((x) => x.id !== id));
    send({ type: 'dialogAnswer', id, choice, checked });
  }, []);

  /**
   * Applies a change to the lesson's progress, with the time spent since the last one, and saves it. The screen can
   * follow `wait` milliseconds later; what the learner does until then already counts from the new progress.
   */
  const update = (change: (p: Progress, now: string) => Progress, wait = 0) => {
    const { current: at } = newest;
    if (at.screen !== 'lesson' && at.screen !== 'complete') return;
    const now = new Date().toISOString();
    const progress = spent(change(at.progress, now), activeSeconds.take(), now);
    send({ type: 'saveProgress', progress });
    const next = lessonView(at.lesson, progress);
    if (!wait) return go(next);
    newest.current = next;
    setTimeout(() => setView(newest.current), wait);
  };

  /** Changes the current project's step counters. */
  const withProject = (fn: (pp: ProjectProgress, steps: Step[], now: string) => ProjectProgress, wait?: number) =>
    update((p, now) => {
      const { lesson } = newest.current as { lesson: Lesson };
      const steps = lesson.projects.find((x) => x.id === p.currentProject)!.steps;
      return { ...p, projects: { ...p.projects, [p.currentProject]: fn(projectProgress(p, p.currentProject, now), steps, now) } };
    }, wait);

  /** Opens another project of the lesson: at its step, or its Complete screen when it's finished. */
  const openProject = (id: string) => update((p, now) => ({ ...p, currentProject: id, projects: { ...p.projects, [id]: projectProgress(p, id, now) } }));

  const screen = (() => {
    switch (view.screen) {
      case 'loading':
        return <main className="center muted">Loading…</main>;
      case 'home':
        return <Home data={view.data} setup={setup} install={install} typed={link} link={view.link} scrollTo={view.scrollTo} theme={theme} onTheme={pickTheme} />;
      case 'building':
        return <Building status={view.status} />;
      case 'error':
        return <ErrorScreen title={view.title} message={view.message} details={view.details} actions={view.actions} />;
      case 'modelError':
        return <ModelError model={view.model} reason={view.reason} fallback={view.fallback} />;
      case 'intro':
        return <Intro lesson={view.lesson} note={view.note} settings={view.settings} pending={pending} background={background} />;
      case 'lesson':
        return (
          <LessonScreen
            lesson={view.lesson}
            progress={view.progress}
            pending={pending}
            background={background}
            previewOpen={previewOpen}
            onChecked={(stepId, ok) => withProject((pp) => recordTry(pp, stepId, ok))}
            onHint={(stepId) => withProject((pp) => recordHint(pp, stepId))}
            onShown={(stepId) => withProject((pp) => recordShown(pp, stepId))}
            onPassed={(wait) => withProject((pp, steps, now) => passStep(pp, steps, now), wait)}
            onJump={(target) => withProject((pp, steps, now) => jumpTo(pp, steps, target, now))}
            onProject={openProject}
            onSaveExit={() => 'progress' in newest.current && send({ type: 'saveExit', progress: spent(newest.current.progress, activeSeconds.take()) })}
          />
        );
      case 'complete':
        return (
          <Complete
            lesson={view.lesson}
            progress={view.progress}
            projectId={view.projectId}
            pending={pending}
            onProject={openProject}
            onSkipped={() => update((p, now) => toSkipped(view.lesson, p, now) ?? p)}
          />
        );
    }
  })();

  return (
    <>
      {/* React 18 doesn't know inert: it needs the attribute's text. */}
      <div {...(popup ? { inert: '' } : {})}>
        <Boundary view={view}>{screen}</Boundary>
      </div>
      <DialogLayer dialogs={dialogs} onAnswer={answer} />
    </>
  );
}

/** Returns the screen for a lesson's progress: the current project's step, or Complete when that project is finished. */
function lessonView(lesson: Lesson, progress: Progress): View {
  const project = lesson.projects.find((p) => p.id === progress.currentProject);
  const finished = project && (progress.projects[project.id]?.index ?? 0) >= project.steps.length;
  return finished ? { screen: 'complete', lesson, progress, projectId: project.id } : { screen: 'lesson', lesson, progress };
}

/** Adds seconds of active time to the current project, and notes that it was open just now. */
function spent(progress: Progress, seconds: number, now = new Date().toISOString()): Progress {
  const id = progress.currentProject;
  const pp = projectProgress(progress, id, now);
  return { ...progress, projects: { ...progress.projects, [id]: { ...pp, activeSeconds: pp.activeSeconds + seconds, lastOpenedAt: now } } };
}

/** Catches a screen that can't be drawn, which would otherwise leave the panel empty: says so and offers Home. The next screen clears it. */
class Boundary extends Component<{ view: View; children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  /** Keeps the error, so that the next render shows it. */
  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  /** Sends the error to the extension's output panel. */
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    send({ type: 'crashed', details: `${error.stack ?? error}${info.componentStack ?? ''}` });
  }

  /** Tries again once there's something else to show. */
  componentDidUpdate(before: { view: View }) {
    if (this.state.error && before.view !== this.props.view) this.setState({ error: undefined });
  }

  /** Shows the screen, or the error. */
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <ErrorScreen title="Something went wrong" message="Learn to Code! couldn’t show this screen. Your progress is saved." details={error.stack ?? String(error)} actions={['home']} />;
  }
}

/**
 * Counts seconds spent actively on lesson steps: while the panel is visible and the learner typed or clicked in the
 * last two minutes. `take()` returns the seconds counted since the last call.
 */
function useActiveSeconds(on: boolean): { take(): number } {
  const counted = useRef(0);
  const lastInput = useRef(Date.now());
  useEffect(() => {
    const touch = () => (lastInput.current = Date.now());
    window.addEventListener('keydown', touch, true);
    window.addEventListener('pointerdown', touch, true);
    return () => {
      window.removeEventListener('keydown', touch, true);
      window.removeEventListener('pointerdown', touch, true);
    };
  }, []);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastInput.current < 120_000) counted.current++;
    }, 1000);
    return () => clearInterval(timer);
  }, [on]);
  return useRef({
    take() {
      const n = counted.current;
      counted.current = 0;
      return n;
    },
  }).current;
}
