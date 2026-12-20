import { createApp } from 'vue';
import { createPinia } from 'pinia';
import {
    ElButton, ElCheckbox, ElDrawer, ElForm, ElFormItem, ElInput, ElOption,
    ElPopover, ElSegmented, ElSelect, ElTable, ElTableColumn, ElTabs, ElTabPane, ElTag,
} from 'element-plus';
import 'element-plus/theme-chalk/base.css';
import 'element-plus/theme-chalk/el-button.css';
import 'element-plus/theme-chalk/el-tag.css';
import 'element-plus/theme-chalk/el-drawer.css';
import 'element-plus/theme-chalk/el-overlay.css';
import 'element-plus/theme-chalk/el-popover.css';
import 'element-plus/theme-chalk/el-popper.css';
import 'element-plus/theme-chalk/el-segmented.css';
import 'element-plus/theme-chalk/el-table.css';
import 'element-plus/theme-chalk/el-table-column.css';
import 'element-plus/theme-chalk/el-tabs.css';
import 'element-plus/theme-chalk/el-tab-pane.css';
import 'element-plus/theme-chalk/el-checkbox.css';
import 'element-plus/theme-chalk/el-form.css';
import 'element-plus/theme-chalk/el-form-item.css';
import 'element-plus/theme-chalk/el-input.css';
import 'element-plus/theme-chalk/el-select.css';
import 'element-plus/theme-chalk/el-option.css';
import './styles/theme.css';
import App from './App.vue';
import { router } from './router';

const app = createApp(App);
app.use(createPinia());
app.component('ElButton', ElButton);
app.component('ElTag', ElTag);
app.component('ElDrawer', ElDrawer);
app.component('ElPopover', ElPopover);
app.component('ElSegmented', ElSegmented);
app.component('ElTable', ElTable);
app.component('ElTableColumn', ElTableColumn);
app.component('ElTabs', ElTabs);
app.component('ElTabPane', ElTabPane);
app.component('ElCheckbox', ElCheckbox);
app.component('ElForm', ElForm);
app.component('ElFormItem', ElFormItem);
app.component('ElInput', ElInput);
app.component('ElSelect', ElSelect);
app.component('ElOption', ElOption);
app.use(router);
app.mount('#app');
