import globals from 'globals';
import js from '@eslint/js';
import eslintPluginVue from 'eslint-plugin-vue';
import ts from 'typescript-eslint';

const timeMessage = 'Show a time with formatTime (src/time.ts), useFormatTime or the Time component, so that it follows the time zone and clock settings and names the zone.';
const timeSyntax = [
    {
        selector: "CallExpression[callee.property.name=/^(toLocale(Date|Time)String|toUTCString|toDateString|toTimeString)$/]",
        message: timeMessage
    },
    {
        selector: "CallExpression[callee.property.name='toLocaleString'][callee.object.type='NewExpression'][callee.object.callee.name='Date']",
        message: timeMessage
    }
];
export default ts.config(
    js.configs.recommended,
    ...ts.configs.recommended,
    ...eslintPluginVue.configs['flat/recommended'],
    {
        languageOptions: {
            sourceType: 'module',
            parserOptions: {
                parser: '@typescript-eslint/parser',
                tsconfigRootDir: import.meta.dirname
            },
            globals: {
                ...globals.browser
            }
        },
        rules: {
            "@typescript-eslint/ban-ts-comment": "warn",
            "vue/component-api-style": ["error", ["script-setup"]],
            "vue/block-lang": ["error", { "script": { "lang": "ts" } }],
            "vue/html-indent": ["error", 4],
            "vue/html-quotes": ["error", "single", { "avoidEscape": false } ],
            "vue/multi-word-component-names": 0,
            "vue/no-multiple-template-root": 0,
            "vue/no-v-model-argument": 0,
            "vue/require-v-for-key": 0
        }
    },
    {
        // TAK-NZ: a time is shown with the formatter in src/time.ts (or the Time component), so that it says its time zone and
        // follows the clock of the settings. Only src/ is checked: the plugins are linted by the image build with this
        // configuration, and a plugin's code must not stop it
        files: ['src/**/*.{ts,vue}'],
        // plugin-loader.ts hands the whole of vue-tabler to the plugins that are loaded at run time
        ignores: ['src/**/*.spec.ts', 'src/time.ts', 'src/plugin-loader.ts'],
        rules: {
            "no-restricted-syntax": ["error", ...timeSyntax],
            "vue/no-restricted-syntax": ["error", ...timeSyntax],
            "no-restricted-imports": ["error", {
                paths: [{
                    name: '@tak-ps/vue-tabler',
                    importNames: ['TablerEpoch'],
                    message: 'Use the Time component (src/components/util/Time.vue): it follows the time zone and clock settings and names the zone.'
                }]
            }]
        }
    },
    {
        files: ['src/test/**/*.ts'],
        rules: {
            "@typescript-eslint/no-explicit-any": "off"
        }
    },
    {
        files: ["public/sw.js"],
        languageOptions: {
            globals: {
                self: "readonly",
                clients: "readonly",
                caches: "readonly",
                fetch: "readonly",
                URL: "readonly",
                console: "readonly",
                location: "readonly"
            }
        }
    }
)
