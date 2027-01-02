let active = false;
let generation = 0;

export function isFeatureActive(): boolean {
  return active;
}

export function getActivationGeneration(): number {
  return generation;
}

export function assertFeatureActive(): number {
  if (!active) {
    throw new Error("工作台：驾驶舱 未启用或已停止。");
  }
  return generation;
}

export function isGenerationCurrent(expected: number): boolean {
  return active && generation === expected;
}

export function activateFeature(): () => void {
  generation += 1;
  const token = generation;
  active = true;
  return () => {
    if (generation === token) {
      active = false;
      generation += 1;
    }
  };
}
