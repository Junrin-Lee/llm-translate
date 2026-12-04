import {
  EmptyReplyError,
  LlmError,
  type ResolvedProfile,
  type TestResult,
  type TranslationClient,
} from '@/llm/types';
import { renderPrompt } from '@/prompts';
import {
  type AppSettings,
  joinProfile,
  resolveForProvider,
  type TranslateFeature,
} from '@/storage/schema';
import { decodeBatch, encodeBatch } from '@/translator/batch';
import { cacheKey, type TranslationCache } from '@/translator/cache';
import type { BgEvent, BgRequest, VideoCueItem } from './protocol';

export interface HandlerDeps {
  getSettings: () => Promise<AppSettings>;
  resolveProfile: (feature: TranslateFeature) => Promise<ResolvedProfile | null>;
  createClient: (profile: ResolvedProfile) => TranslationClient;
  /** Optional caches; omitted in tests to exercise the live path. */
  selectionCache?: TranslationCache;
  pageCache?: TranslationCache;
}

function errorEvent(error: unknown): BgEvent {
  if (error instanceof LlmError) return { type: 'error', code: error.code, message: error.message };
  return {
    type: 'error',
    code: 'network',
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Route one background request to the storage/prompt/LLM layers, pushing
 * results out via `emit`. Kept free of Chrome APIs so it is unit-testable;
 * entrypoints/background.ts wires it to a runtime Port.
 */
export async function handleRequest(
  req: BgRequest,
  emit: (event: BgEvent) => void,
  deps: HandlerDeps,
  signal?: AbortSignal,
): Promise<void> {
  const emitTestResult = (result: TestResult) =>
    emit({
      type: 'test-result',
      ok: result.ok,
      latencyMs: result.latencyMs,
      errorCode: result.error?.code,
      message: result.error?.message,
    });

  try {
    switch (req.kind) {
      case 'translate-stream': {
        const settings = await deps.getSettings();
        const profile = await deps.resolveProfile('selection');
        if (!profile) {
          emit({ type: 'error', code: 'not_found', message: 'No provider configured' });
          return;
        }
        const rendered = renderPrompt(req.promptKind, req.vars, settings.prompts);
        const key = cacheKey({
          protocol: profile.protocol,
          model: profile.model,
          promptVersion: rendered.version,
          targetLang: req.vars.targetLang,
          kind: req.promptKind,
          text: req.vars.text,
        });

        if (!req.bypassCache) {
          const hit = await deps.selectionCache?.get(key);
          if (hit != null) {
            emit({ type: 'delta', text: hit });
            emit({ type: 'done' });
            return;
          }
        }

        const client = deps.createClient(profile);
        const result = await client.stream(
          { system: rendered.system, user: rendered.user, model: profile.model },
          (text) => emit({ type: 'delta', text }),
          signal,
        );
        await deps.selectionCache?.set(key, result.text);
        emit({ type: 'done', usage: result.usage });
        return;
      }
      case 'search-stream': {
        const settings = await deps.getSettings();
        const profile = await deps.resolveProfile('search');
        if (!profile) {
          emit({ type: 'error', code: 'not_found', message: 'No provider configured' });
          return;
        }
        // No cache on purpose: a search should reflect what the model finds now.
        const rendered = renderPrompt('selectionSearch', req.vars, settings.prompts);
        const client = deps.createClient(profile);
        const result = await client.stream(
          { system: rendered.system, user: rendered.user, model: profile.model },
          (text) => emit({ type: 'delta', text }),
          signal,
        );
        emit({ type: 'done', usage: result.usage });
        return;
      }
      case 'translate-batch': {
        const settings = await deps.getSettings();
        const profile = await deps.resolveProfile('page');
        if (!profile) {
          emit({ type: 'error', code: 'not_found', message: 'No provider configured' });
          return;
        }
        const rendered = renderPrompt(
          'pageBatch',
          { ...req.vars, text: req.payload },
          settings.prompts,
        );
        const key = cacheKey({
          protocol: profile.protocol,
          model: profile.model,
          promptVersion: rendered.version,
          targetLang: req.vars.targetLang,
          kind: 'pageBatch',
          text: req.payload,
        });

        const hit = await deps.pageCache?.get(key);
        if (hit != null) {
          emit({ type: 'batch-result', text: hit });
          return;
        }

        const client = deps.createClient(profile);
        const result = await client.complete(
          { system: rendered.system, user: rendered.user, model: profile.model },
          signal,
        );
        await deps.pageCache?.set(key, result.text);
        emit({ type: 'batch-result', text: result.text });
        return;
      }
      case 'translate-video': {
        const settings = await deps.getSettings();
        const profile = await deps.resolveProfile('video');
        if (!profile) {
          emit({ type: 'error', code: 'not_found', message: 'No provider configured' });
          return;
        }
        // One cache entry per cue (not per batch), so a cue already translated
        // in any earlier batch or session is served without a request.
        const version = renderPrompt(
          'videoBatch',
          { ...req.vars, text: '' },
          settings.prompts,
        ).version;
        const keyFor = (text: string) =>
          cacheKey({
            protocol: profile.protocol,
            model: profile.model,
            promptVersion: version,
            targetLang: req.vars.targetLang,
            kind: 'videoCue',
            text,
          });
        const results: VideoCueItem[] = [];
        const misses: VideoCueItem[] = [];
        for (const cue of req.cues) {
          const hit = await deps.pageCache?.get(keyFor(cue.text));
          if (hit != null) results.push({ id: cue.id, text: hit });
          else misses.push(cue);
        }
        if (misses.length > 0) {
          // Preceding cues ride along as '#' lines before the first marker; the
          // prompt tells the model they are context only, and decodeBatch
          // ignores anything before the first marker anyway.
          const context = req.context.map((line) => `# ${line}`).join('\n');
          const text = context ? `${context}\n\n${encodeBatch(misses)}` : encodeBatch(misses);
          const rendered = renderPrompt('videoBatch', { ...req.vars, text }, settings.prompts);
          const client = deps.createClient(profile);
          let reply = '';
          try {
            const result = await client.complete(
              { system: rendered.system, user: rendered.user, model: profile.model },
              signal,
            );
            reply = result.text;
          } catch (error) {
            // A reply with no content adds nothing, but the cues served from the
            // cache are still good; any other failure fails the batch.
            if (!(error instanceof EmptyReplyError) || results.length === 0) throw error;
          }
          const decoded = decodeBatch(reply);
          for (const cue of misses) {
            const translated = decoded.get(cue.id);
            if (!translated) continue;
            results.push({ id: cue.id, text: translated });
            await deps.pageCache?.set(keyFor(cue.text), translated);
          }
        }
        // Dropping some markers is tolerated (those cues keep the original), but
        // a reply with nothing usable is a failed batch, not an empty success.
        if (results.length === 0) {
          throw new LlmError('bad_response', 'The model reply had no usable subtitle lines');
        }
        emit({ type: 'video-result', cues: results });
        return;
      }
      case 'translate-image': {
        const settings = await deps.getSettings();
        const profile = await deps.resolveProfile('image');
        if (!profile) {
          emit({ type: 'error', code: 'not_found', message: 'No provider configured' });
          return;
        }
        // No cache on purpose: captures rarely repeat (ADR-0006).
        const rendered = renderPrompt('imageText', { ...req.vars, text: '' }, settings.prompts);
        const client = deps.createClient(profile);
        const result = await client.stream(
          {
            system: rendered.system,
            user: rendered.user,
            model: profile.model,
            images: [req.image],
          },
          (text) => emit({ type: 'delta', text }),
          signal,
        );
        emit({ type: 'done', usage: result.usage });
        return;
      }
      case 'list-models': {
        const settings = await deps.getSettings();
        const provider = settings.providers.find((p) => p.id === req.providerId);
        if (!provider) {
          emit({ type: 'error', code: 'not_found', message: 'Provider not found' });
          return;
        }
        // No local catch: a failure here is an operation failure, so the outer
        // handler turns it into { type: 'error' } with the real code and message.
        const models = await deps.createClient(resolveForProvider(provider)).listModels();
        emit({ type: 'models', models });
        return;
      }
      case 'test-provider': {
        const settings = await deps.getSettings();
        const provider = settings.providers.find((p) => p.id === req.providerId);
        if (!provider) {
          emit({ type: 'error', code: 'not_found', message: 'Provider not found' });
          return;
        }
        // Connection probe: the same failure is a verdict here, not an operation
        // error, so it is caught locally and reported as a test-result.
        const start = Date.now();
        try {
          await deps.createClient(resolveForProvider(provider)).listModels();
          emitTestResult({ ok: true, latencyMs: Date.now() - start });
        } catch (error) {
          emitTestResult({
            ok: false,
            error: error instanceof LlmError ? error : new LlmError('network', String(error)),
          });
        }
        return;
      }
      case 'test-model': {
        const settings = await deps.getSettings();
        const model = settings.models.find((m) => m.id === req.modelId);
        const provider = model && settings.providers.find((p) => p.id === model.providerId);
        if (!model || !provider) {
          emit({ type: 'error', code: 'not_found', message: 'Model or its provider not found' });
          return;
        }
        emitTestResult(await deps.createClient(joinProfile(provider, model)).testConnection());
        return;
      }
      default: {
        const unknown = req as { kind?: string };
        emit({
          type: 'error',
          code: 'bad_response',
          message: `Unsupported request: ${unknown.kind}`,
        });
      }
    }
  } catch (error) {
    emit(errorEvent(error));
  }
}
