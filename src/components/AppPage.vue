<script setup lang="ts">
import AppPageHeader from './AppPageHeader.vue'

defineProps<{ title?: string; description?: string }>()
</script>

<template>
  <!-- Main navigation mounts a fresh AppPage per page, so the enter fade runs on
       page switches only; reactive updates inside the page never replay it. -->
  <div class="page app-page" data-page-enter>
    <AppPageHeader v-if="title" :title="title" :description="description">
      <template v-if="$slots.description" #description><slot name="description" /></template>
      <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    </AppPageHeader>
    <slot />
  </div>
</template>

<style scoped>
.app-page {
  width: 100%;
  min-width: 0;
}
</style>
