<script setup lang="ts">
// A simulated actor: each "send" is a turn that updates its state and saves a
// snapshot; "crash" loses the process (in-memory state), and the actor resumes
// from its last snapshot. Shows the demo contract: keys handled on `document`
// with preventDefault, and the deck's `talk:step` events heard on the slide.
import { onMounted, onUnmounted, ref } from "vue"

const memory = ref<number | null>(0)
const saved = ref(0)
const log = ref<string[]>([])
const crashed = ref(false)
const root = ref<HTMLElement>()

const send = () => {
  if (crashed.value) return
  memory.value = (memory.value ?? 0) + 1
  saved.value = memory.value
  log.value = [`turn: count ${memory.value}, saved`, ...log.value].slice(0, 5)
}
const crash = () => {
  if (crashed.value) return
  crashed.value = true
  memory.value = null
  log.value = ["crash: process gone", ...log.value].slice(0, 5)
  setTimeout(() => {
    memory.value = saved.value
    crashed.value = false
    log.value = [`resume: count ${saved.value}, from its snapshot`, ...log.value].slice(0, 5)
  }, 1200)
}

const onKey = (e: KeyboardEvent) => {
  if (!root.value?.closest(".frame.current")) return
  if (e.key === "s") send()
  else if (e.key === "c") crash()
  else return
  e.preventDefault()
}
const onStep = (e: Event) => {
  if ((e as CustomEvent).detail.step === 1 && !crashed.value) crash()
}
onMounted(() => {
  document.addEventListener("keydown", onKey)
  root.value?.closest(".slide")?.addEventListener("talk:step", onStep)
})
onUnmounted(() => document.removeEventListener("keydown", onKey))
</script>

<template>
  <div ref="root" class="crash">
    <div class="actor" :class="{ down: crashed }">
      <div class="label">counter</div>
      <div class="value">{{ memory ?? "—" }}</div>
      <div class="snap">snapshot {{ saved }}</div>
    </div>
    <div class="controls">
      <button @click="send" :disabled="crashed">send <kbd>S</kbd></button>
      <button @click="crash" :disabled="crashed" class="danger">crash <kbd>C</kbd></button>
    </div>
    <ol class="log">
      <li v-for="(l, i) in log" :key="i + l">{{ l }}</li>
    </ol>
  </div>
</template>

<style scoped>
.crash {
  display: grid;
  grid-template-columns: 520px 1fr;
  gap: 32px 64px;
  align-items: start;
}
.actor {
  grid-row: span 2;
  padding: 48px;
  border-radius: 32px;
  background: var(--surface-2);
  border: 2px solid var(--clay);
  text-align: center;
  transition: all 0.3s ease;
}
.actor.down {
  border-color: var(--rose);
  opacity: 0.4;
  transform: scale(0.96);
}
.label {
  font-family: var(--mono);
  color: var(--muted);
  font-size: 28px;
}
.value {
  font-family: var(--serif);
  font-size: 220px;
  line-height: 1.1;
}
.snap {
  font-family: var(--mono);
  color: var(--sage);
  font-size: 28px;
}
.controls {
  display: flex;
  gap: 24px;
}
button {
  font: 32px var(--sans);
  padding: 16px 32px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
}
button.danger {
  color: var(--rose);
}
button:disabled {
  opacity: 0.4;
  cursor: default;
}
kbd {
  font: 22px var(--mono);
  color: var(--muted);
  margin-left: 8px;
}
.log {
  margin: 0;
  padding: 0;
  list-style: none;
  font: 30px var(--mono);
  color: var(--text-2);
}
.log li:first-child {
  color: var(--clay-2);
}
</style>
