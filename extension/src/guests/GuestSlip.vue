<script setup lang="ts">
/** The A4 slip (spec 8.3): credentials in large monospace. No VLAN, no QR code. */
import type { SlipContent } from './slip';

defineProps<{ content: SlipContent }>();
</script>

<template>
    <article class="slip">
        <h1>{{ content.heading }}</h1>
        <p
            v-if="content.subline"
            class="slip-sub"
        >
            {{ content.subline }}
        </p>
        <div class="slip-box">
            <div class="slip-k">
                {{ $t('slip.ssid') }}
            </div>
            <div class="slip-v">
                {{ content.ssid }}
            </div>
        </div>
        <div class="slip-box">
            <div class="slip-k">
                {{ $t('slip.username') }}
            </div>
            <div class="slip-v">
                {{ content.username }}
            </div>
        </div>
        <div class="slip-box">
            <div class="slip-k">
                {{ $t('slip.password') }}
            </div>
            <div class="slip-v">
                {{ content.password }}
            </div>
        </div>
        <p class="slip-meta">
            <b>{{ $t('slip.valid') }}:</b> {{ content.validity }}
            <template v-if="content.note">
                <br><b>{{ $t('slip.note') }}:</b> {{ content.note }}
            </template>
        </p>
        <p
            v-if="content.infoText"
            class="slip-info"
        >
            {{ content.infoText }}
        </p>
    </article>
</template>

<style scoped>
.slip {
    color: #111;
    background: #fff;
    font-family: Lato, ui-sans-serif, system-ui, sans-serif;
}
h1 {
    margin: 0 0 4px;
    font-size: 28px;
}
.slip-sub {
    margin: 0 0 28px;
    color: #444;
    font-size: 16px;
}
.slip-box {
    margin-bottom: 14px;
    padding: 16px 20px;
    border: 1.5px solid #111;
    border-radius: 8px;
}
.slip-k {
    color: #555;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
}
.slip-v {
    margin-top: 2px;
    font-family: ui-monospace, Menlo, monospace;
    font-size: 30px;
    font-weight: 700;
    letter-spacing: 0.04em;
    overflow-wrap: anywhere;
}
.slip-meta {
    margin-top: 18px;
    font-size: 16px;
    line-height: 1.7;
    white-space: pre-line;
}
.slip-info {
    margin-top: 24px;
    padding-top: 10px;
    border-top: 1px solid #ccc;
    color: #444;
    font-size: 14px;
    white-space: pre-line;
}
</style>
