<template>
  <div>
    <div class="flex items-center justify-between">
      <slot name="label" />
      <UPopover arrow :content="{ side: 'right' }">
        <UButton
          icon="i-lucide-circle-help"
          color="primary"
          variant="link"
          size="sm"
          aria-label="Help"
          class="p-1.5 lg:p-1 -m-1.5 lg:-m-1"
        />
        <template #content>
          <div class="max-w-64 p-3 text-sm">
            <slot name="help" />
          </div>
        </template>
      </UPopover>
    </div>
    <slot />
  </div>
</template>
