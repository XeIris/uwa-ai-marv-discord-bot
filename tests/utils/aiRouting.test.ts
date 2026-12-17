import { describe, test, expect } from 'bun:test';
import { resolveTurnModel, type Persona } from '../../utils/ai';
import { creditsForTokens } from '../../utils/aiPricing';
import personas from '../../data/aiPersonas.json';

const dual: Persona = {
  name: 'Dual',
  provider: 'openrouter',
  model: 'text/model',
  providerRouting: { sort: 'price' },
  visionModel: 'vision/model',
  visionProviderRouting: { only: ['someone'] },
};

describe('resolveTurnModel', () => {
  test('text turns take the cheap model and its routing', () => {
    expect(resolveTurnModel(dual, false)).toEqual({
      model: 'text/model',
      providerRouting: { sort: 'price' },
    });
  });

  test('turns with readable media take the vision model', () => {
    expect(resolveTurnModel(dual, true)).toEqual({
      model: 'vision/model',
      providerRouting: { only: ['someone'] },
    });
  });

  test('routing never leaks across models', () => {
    // A provider pin for the text model is meaningless (and often invalid) for
    // the vision model — it must not ride along.
    const oneSided: Persona = { ...dual, visionProviderRouting: undefined };
    expect(resolveTurnModel(oneSided, true).providerRouting).toBeUndefined();
  });

  test('a persona without a vision model always uses its single model', () => {
    const single: Persona = { name: 'Single', provider: 'openrouter', model: 'only/model' };
    expect(resolveTurnModel(single, true)).toEqual({
      model: 'only/model',
      providerRouting: undefined,
    });
  });
});

describe('Marv persona wiring', () => {
  const marv = (personas as any).personas.find((p: any) => p.name === 'Marv') as Persona;

  test('runs on the DeepSeek Flash alias, tilde included', () => {
    // The `~` marks an OpenRouter "latest" alias and is part of the id: without
    // it every request 400s with "not a valid model ID". Not a typo.
    expect(marv.model).toBe('~deepseek/deepseek-flash-latest');
  });

  test('has its own credit price rather than the 1x/1x fallback', () => {
    expect(creditsForTokens(marv.model, 1000, 1000))
      .not.toBe(creditsForTokens('some/unknown-model', 1000, 1000));
  });

  test('reads media on its single model, with no vision route', () => {
    // DeepSeek Flash takes image input itself, so there is nothing to route
    // away to — every turn, media or not, runs on the one model.
    expect(marv.visionModel).toBeUndefined();
    expect(resolveTurnModel(marv, true).model).toBe(marv.model);
    expect(resolveTurnModel(marv, false).model).toBe(marv.model);
  });

  test('declares the input modalities the model actually supports', () => {
    // Video and audio are absent deliberately: the model takes images only, and
    // the system prompt tells Marv he cannot watch or hear.
    expect(marv.mediaInput).toEqual(['image']);
  });

  test('turns chat reasoning off, on media turns too', () => {
    expect(resolveTurnModel(marv, false).reasoning).toEqual({ enabled: false });
    expect(resolveTurnModel(marv, true).reasoning).toEqual({ enabled: false });
  });

  test('never routes to a provider that retains prompts', () => {
    // OpenRouter defaults to data_collection: "allow". Marv's prompts carry
    // member usernames, so the deny must survive any change of model.
    expect(marv.providerRouting).toEqual({ data_collection: 'deny' });
    expect(resolveTurnModel(marv, false).providerRouting)
      .toEqual({ data_collection: 'deny' });
    expect(resolveTurnModel(marv, true).providerRouting)
      .toEqual({ data_collection: 'deny' });
  });
});
