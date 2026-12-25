import { useCallback, useEffect, useRef, useState } from 'react';
import type { Lesson } from '../../shared/lesson';
import type { BuildStatus, Dialog, ErrorAction, HomeData, InstallState, SetupItem, ToWebview } from '../../shared/messages';
import { jumpTo, newProjectProgress, passStep, projectProgress, recordHint, recordShown, recordTry, type Progress, type QuestionSettings } from '../../shared/progress';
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
  const [dialogs, setDialogs] = useState<Dialog[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [background, setBackground] = useState<BuildStatus | undefined>();
  const [setup, setSetup] = useState<SetupItem[]>();
  const [install, setInstall] = useState<InstallState>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const activeSeconds = useActiveSeconds(view.screen === 'lesson');

  useEffect(() => {
    const onMessage = ({ data: m }: MessageEvent<ToWebview>) => {
      switch (m.type) {
        case 'home':
          setBackground(undefined);
          return setView({ screen: 'home', data: m.data, link: m.url === undefined ? undefined : { value: m.url }, scrollTo: m.scrollTo && { value: m.scrollTo } });
        case 'setup':
          return setSetup(m.items);
        case 'install':
          return setInstall(m.state);
        case 'progress':
          if (m.status.background) return setBackground(m.status);
          return setView({ screen: 'building', status: m.status });
        case 'intro':
          setPending(m.pending ?? []);
          return setView({ screen: 'intro', lesson: m.lesson, note: m.note, settings: m.settings });
        case 'lesson':
          setPending(m.pending ?? []);
          return setView({ screen: 'lesson', lesson: m.lesson, progress: m.progress });
        case 'lessonUpdated':
          setPending(m.pending);
          if (!m.pending.length) setBackground(undefined);
          return setView((v) => ('lesson' in v && v.lesson.id === m.lesson.id ? { ...v, lesson: m.lesson } : v));
        case 'error':
          return setView({ screen: 'error', title: m.title, message: m.message, details: m.details, actions: m.actions });
        case 'modelError':
          return setView({ screen: 'modelError', model: m.model, reason: m.reason, fallback: m.fallback });
        case 'modelChecked':
          return setView((v) => (v.screen === 'home' ? { ...v, data: { ...v.data, checkedModels: { ...v.data.checkedModels, [m.model]: m.fullName } } } : v));
        case 'dialog':
          return setDialogs((d) => [...d.filter((x) => x.id !== m.dialog.id), m.dialog]);
        case 'closeDialog':
          return setDialogs((d) => d.filter((x) => x.id !== m.id));
        case 'preview':
          return setPreviewOpen(m.open);
      }
    };
    window.addEventListener('message', onMessage);
    send({ type: 'ready' });
    if (import.meta.env.DEV) Object.assign(window, { __setView: setView });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  /** Applies a change to the current project's progress, saves it, and shows Complete when the project is finished. */
  const update = useCallback(
    (change: (p: Progress, now: string) => Progress) => {
      setView((v) => {
        if (v.screen !== 'lesson') return v;
        const now = new Date().toISOString();
        const changed = change(v.progress, now);
        const id = changed.currentProject;
        const pp = projectProgress(changed, id, now);
        const progress: Progress = { ...changed, projects: { ...changed.projects, [id]: { ...pp, activeSeconds: pp.activeSeconds + activeSeconds.take(), lastOpenedAt: now } } };
        send({ type: 'saveProgress', progress });
        const project = v.lesson.projects.find((p) => p.id === id)!;
        if (progress.projects[id].index >= project.steps.length) return { screen: 'complete', lesson: v.lesson, progress, projectId: id };
        return { ...v, progress };
      });
    },
    [activeSeconds],
  );

  /** Changes the current project's step counters. */
  const withProject = (fn: (pp: Progress['projects'][string], steps: Lesson['projects'][number]['steps'], now: string) => Progress['projects'][string]) =>
    update((p, now) => {
      const lesson = (view as { lesson: Lesson }).lesson;
      const steps = lesson.projects.find((x) => x.id === p.currentProject)!.steps;
      return { ...p, projects: { ...p.projects, [p.currentProject]: fn(projectProgress(p, p.currentProject, now), steps, now) } };
    });

  const screen = (() => {
    switch (view.screen) {
      case 'loading':
        return <main className="center muted">Loading…</main>;
      case 'home':
        return <Home data={view.data} setup={setup} install={install} link={view.link} scrollTo={view.scrollTo} />;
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
            onPassed={() => withProject((pp, steps, now) => passStep(pp, steps, now))}
            onJump={(target) => withProject((pp, steps, now) => jumpTo(pp, steps, target, now))}
            onProject={(id) => update((p, now) => ({ ...p, currentProject: id, projects: { ...p.projects, [id]: p.projects[id] ?? newProjectProgress(now) } }))}
            onSaveExit={() => {
              const now = new Date().toISOString();
              const id = view.progress.currentProject;
              const pp = projectProgress(view.progress, id, now);
              send({ type: 'saveExit', progress: { ...view.progress, projects: { ...view.progress.projects, [id]: { ...pp, activeSeconds: pp.activeSeconds + activeSeconds.take() } } } });
            }}
          />
        );
      case 'complete':
        return (
          <Complete
            lesson={view.lesson}
            progress={view.progress}
            projectId={view.projectId}
            pending={pending}
            onProject={(id) => {
              const now = new Date().toISOString();
              const progress: Progress = { ...view.progress, currentProject: id, projects: { ...view.progress.projects, [id]: view.progress.projects[id] ?? newProjectProgress(now) } };
              send({ type: 'saveProgress', progress });
              setView({ screen: 'lesson', lesson: view.lesson, progress });
            }}
          />
        );
    }
  })();

  return (
    <>
      {screen}
      <DialogLayer dialogs={dialogs} onAnswer={(id, choice, checked) => {
        setDialogs((d) => d.filter((x) => x.id !== id));
        send({ type: 'dialogAnswer', id, choice, checked });
      }} />
    </>
  );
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
