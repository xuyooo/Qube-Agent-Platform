import type {
  ContextBuilder,
  LifecycleGuard,
  Reconciler,
  ResourceManager,
  RunLifecycle,
  StateMachine,
} from '../../server/ports.js'
import { Script } from './control.js'

export class FakeStateMachine implements StateMachine {
  readonly applyScript = new Script<
    Parameters<StateMachine['apply']>,
    Awaited<ReturnType<StateMachine['apply']>>
  >()
  readonly apply = this.applyScript.invoke
}

export class FakeReconciler implements Reconciler {
  readonly reconcileScript = new Script<
    Parameters<Reconciler['reconcile']>,
    Awaited<ReturnType<Reconciler['reconcile']>>
  >()
  readonly reconcile = this.reconcileScript.invoke
}

export class FakeRunLifecycle implements RunLifecycle {
  readonly claimScript = new Script<
    Parameters<RunLifecycle['claim']>,
    Awaited<ReturnType<RunLifecycle['claim']>>
  >()
  readonly claim = this.claimScript.invoke
  readonly projectScript = new Script<
    Parameters<RunLifecycle['project']>,
    Awaited<ReturnType<RunLifecycle['project']>>
  >()
  readonly project = this.projectScript.invoke
  readonly applyOutcomeScript = new Script<
    Parameters<RunLifecycle['applyOutcome']>,
    Awaited<ReturnType<RunLifecycle['applyOutcome']>>
  >()
  readonly applyOutcome = this.applyOutcomeScript.invoke
  readonly dispatchScript = new Script<
    Parameters<RunLifecycle['dispatch']>,
    Awaited<ReturnType<RunLifecycle['dispatch']>>
  >()
  readonly dispatch = this.dispatchScript.invoke
  readonly interruptScript = new Script<
    Parameters<RunLifecycle['interrupt']>,
    Awaited<ReturnType<RunLifecycle['interrupt']>>
  >()
  readonly interrupt = this.interruptScript.invoke
  readonly resolveScript = new Script<
    Parameters<RunLifecycle['resolve']>,
    Awaited<ReturnType<RunLifecycle['resolve']>>
  >()
  readonly resolve = this.resolveScript.invoke
}

export class FakeContextBuilder implements ContextBuilder {
  readonly buildScript = new Script<
    Parameters<ContextBuilder['build']>,
    Awaited<ReturnType<ContextBuilder['build']>>
  >()
  readonly build = this.buildScript.invoke
}

export class FakeResourceManager implements ResourceManager {
  readonly prepareScript = new Script<
    Parameters<ResourceManager['prepare']>,
    Awaited<ReturnType<ResourceManager['prepare']>>
  >()
  readonly prepare = this.prepareScript.invoke
  readonly operateScript = new Script<
    Parameters<ResourceManager['operate']>,
    Awaited<ReturnType<ResourceManager['operate']>>
  >()
  readonly operate = this.operateScript.invoke
  readonly sealScript = new Script<
    Parameters<ResourceManager['seal']>,
    Awaited<ReturnType<ResourceManager['seal']>>
  >()
  readonly seal = this.sealScript.invoke
  readonly verifyScript = new Script<
    Parameters<ResourceManager['verify']>,
    Awaited<ReturnType<ResourceManager['verify']>>
  >()
  readonly verify = this.verifyScript.invoke
  readonly restoreScript = new Script<
    Parameters<ResourceManager['restore']>,
    Awaited<ReturnType<ResourceManager['restore']>>
  >()
  readonly restore = this.restoreScript.invoke
  readonly releaseScript = new Script<
    Parameters<ResourceManager['release']>,
    Awaited<ReturnType<ResourceManager['release']>>
  >()
  readonly release = this.releaseScript.invoke
  readonly probeScript = new Script<
    Parameters<ResourceManager['probe']>,
    Awaited<ReturnType<ResourceManager['probe']>>
  >()
  readonly probe = this.probeScript.invoke
}

export class FakeLifecycleGuard implements LifecycleGuard {
  readonly canStartScript = new Script<
    Parameters<LifecycleGuard['canStart']>,
    Awaited<ReturnType<LifecycleGuard['canStart']>>
  >()
  readonly canStart = this.canStartScript.invoke
  readonly canContinueScript = new Script<
    Parameters<LifecycleGuard['canContinue']>,
    Awaited<ReturnType<LifecycleGuard['canContinue']>>
  >()
  readonly canContinue = this.canContinueScript.invoke
  readonly canChangeScript = new Script<
    Parameters<LifecycleGuard['canChange']>,
    Awaited<ReturnType<LifecycleGuard['canChange']>>
  >()
  readonly canChange = this.canChangeScript.invoke
  readonly canUninstallScript = new Script<
    Parameters<LifecycleGuard['canUninstall']>,
    Awaited<ReturnType<LifecycleGuard['canUninstall']>>
  >()
  readonly canUninstall = this.canUninstallScript.invoke
}
