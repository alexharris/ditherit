<script setup lang="ts">
import { CONTRAST_RANGE, DEFAULT_CONTRAST, DEFAULT_GAMMA, GAMMA_RANGE } from '~/utils/tone'

const { gamma, contrast } = useDithering()

const isAdjusted = computed(() => gamma.value !== DEFAULT_GAMMA || contrast.value !== DEFAULT_CONTRAST)

function reset() {
  gamma.value = DEFAULT_GAMMA
  contrast.value = DEFAULT_CONTRAST
}
</script>

<template>
  <div class="space-y-3">
    <HelpTooltip>
      <template #label>
        <span class="text-xs font-medium uppercase tracking-wide text-muted">Gamma</span>
      </template>
      <template #help>
        Brightens or darkens the midtones before dithering. Black and white stay the same.
      </template>
      <div class="mt-2">
        <USlider
          v-model="gamma"
          v-bind="GAMMA_RANGE"
          aria-label="Gamma"
        />
        <span class="text-xs text-gray-500">{{ gamma.toFixed(2) }}</span>
      </div>
    </HelpTooltip>

    <HelpTooltip>
      <template #label>
        <span class="text-xs font-medium uppercase tracking-wide text-muted">Contrast</span>
      </template>
      <template #help>
        Pushes light and dark areas further apart, or closer together, before dithering.
      </template>
      <div class="mt-2">
        <USlider
          v-model="contrast"
          v-bind="CONTRAST_RANGE"
          aria-label="Contrast"
        />
        <span class="text-xs text-gray-500">{{ contrast > 0 ? '+' : '' }}{{ contrast }}</span>
      </div>
    </HelpTooltip>

    <UButton
      v-if="isAdjusted"
      label="Reset"
      icon="i-lucide-rotate-ccw"
      color="neutral"
      variant="ghost"
      size="xs"
      class="-mx-2"
      aria-label="Reset gamma and contrast"
      @click="reset"
    />
  </div>
</template>
