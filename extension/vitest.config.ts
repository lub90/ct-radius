import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import path from "path";

const alias = { "@": path.resolve(__dirname, "src") };
const env = { TZ: "Europe/Berlin" };

export default defineConfig({
    test: {
        projects: [
            {
                resolve: { alias },
                test: {
                    name: "rules",
                    environment: "node",
                    include: ["tests/**/*.test.ts"],
                    exclude: ["tests/views/**"],
                    env
                }
            },
            {
                plugins: [vue()],
                resolve: { alias },
                test: {
                    name: "views",
                    environment: "jsdom",
                    include: ["tests/views/**/*.test.ts"],
                    setupFiles: ["tests/setup.ts"],
                    server: { deps: { inline: ["vuetify"] } },
                    css: false,
                    env
                }
            }
        ]
    }
});
