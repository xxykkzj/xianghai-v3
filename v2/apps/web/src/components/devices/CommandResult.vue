<script setup lang="ts">
import {computed} from 'vue';
import type {StaffDeviceCommand,DeviceMovePreparation} from '@hms/contracts';
import {businessStateLabels,commandKindLabels,commandStateLabels,commandErrorText,issueSummary,physicalCardState,isConfirmedNoCard,readObservationFacts} from '../../devices/command-presentation';
import {displayInstant} from '../../stays/time';
const props=defineProps<{command:StaffDeviceCommand;preparationBatch?:DeviceMovePreparation['commands'][number]|undefined}>();
const summary=computed(()=>issueSummary(props.command,props.preparationBatch?.id===props.command.id?props.preparationBatch:undefined));
const physical=computed(()=>props.command.cards.length?props.command.cards:props.command.result?.kind==='ISSUE'?props.command.result.cards.map((card,ordinal)=>({...card,ordinal,keyCardId:null,voidedAt:null,bindingError:null})):[]);
const observations=computed(()=>props.command.result?.kind==='READ'?props.command.result.observations??[]:[]);
</script>
<template><section class="inventory-panel command-result" data-testid="device-command-result">
<div class="roster-heading"><h2>{{commandKindLabels[command.payload.kind]}}</h2><strong>{{commandStateLabels[command.state]}}</strong></div>
<p v-if="command.state==='PENDING'||command.state==='CLAIMED'">{{command.payload.kind==='DISABLE'?'请放好所选房卡，读卡和注销期间不要换卡。':'请在对应发卡器前按提示放卡、逐张换卡。'}}设备请求最长等待 300 秒；等待中不自动重发。</p>
<p v-if="command.state==='UNKNOWN'" class="verification-note">{{command.payload.kind==='DISABLE'?'注销结果未知，请先读卡核对，不要重复注销。':command.payload.kind==='READ'?'读卡结果尚未完整确认。请重新读取核对，不能据此补登记或允许另行发卡。':'结果未知不等于未制卡。请先读卡核对，明确补登记或允许另行发卡；系统不会自动重发。'}}</p>
<p>建立于 {{displayInstant(command.createdAt)}}<span v-if="command.claimedAt"> · 领取于 {{displayInstant(command.claimedAt)}}</span></p>
<p v-if="command.state==='CLAIMED'&&command.unknownAfter">未收到明确结果时，最早在 {{displayInstant(command.unknownAfter)}} 后由服务端判定未知；当前仍以查询状态为准。</p>
<template v-if="command.payload.kind==='ISSUE'"><p>本批 {{command.payload.amount}} 张 · {{command.payload.issueKind==='NEW'?'新制':'增制'}} · 门锁代号 {{command.payload.lockCode}}</p>
<p>请求有效期 {{displayInstant(command.payload.validFrom)}} 至 {{displayInstant(command.payload.validUntil)}}</p>
<p v-if="summary" data-testid="command-card-counts">服务端已确认 {{summary.confirmed}} 张 · 尚未核实 {{summary.unverified}} 张<span v-if="summary.failedRemainder!==null"> · 本批未写成 {{summary.failedRemainder}} 张</span></p>
<p v-if="summary?.failedRemainder" class="verification-note">已写好的卡保留。核对后只另行提交需要补发的张数，不重新提交整批。</p></template>
<p v-if="command.result?.errorCode" class="verification-note">{{observations.length?'读卡回报不完整或存在矛盾，请重新读取并核对实体卡。':commandErrorText(command.result)}}<br/>错误代码 {{command.result.errorCode}}</p>
<div v-if="command.result?.kind==='READ'&&command.result.card" data-testid="read-card-facts"><h3>实际读卡事实</h3><p>芯片序列号 {{command.result.card.chipSerial}}</p><p>门锁代号 {{command.result.card.lockCode}}</p><p>有效期 {{displayInstant(command.result.card.validFrom)}} 至 {{displayInstant(command.result.card.validUntil)}}</p><p>这是设备读取的芯片信息，不能推断卡面印刷号码，也不会自动补登记。</p></div>
<section v-if="observations.length" data-testid="read-partial-observations"><h3>本次读到的部分信息</h3><p>以下各次观察独立保留，未读到的字段不会补猜。这些信息尚不能证明一张完整有效的客房卡，不能据此补登记或允许另行发卡；请重新读取核对。</p><article v-for="(observation,index) in observations" :key="index"><h4>第 {{index+1}} 次观察</h4><p v-for="fact in readObservationFacts(observation)" :key="fact.label">{{fact.label}}：{{fact.value}}</p></article></section>
<p v-if="isConfirmedNoCard(command)">本次读取明确未检测到卡；不能据此判定原批次所有卡都没有写入。</p>
<p v-if="command.result?.kind==='DISABLE'&&command.result.chipSerial">设备回报芯片序列号 {{command.result.chipSerial}}</p>
<p v-if="command.payload.kind==='DISABLE'&&command.state==='SUCCEEDED'&&command.businessState==='APPLIED'" data-testid="device-card-returned">此卡已按设备确认结果登记为已收回。</p>
<h3>住宿登记结果</h3><p>{{businessStateLabels[command.businessState]}}</p><p v-if="command.businessError">核对代码 {{command.businessError}}。设备回报不能代替住宿记录的核对。</p>
<article v-for="card in physical" :key="card.ordinal" class="physical-card" :data-testid="'physical-card-'+card.ordinal"><h3>第 {{card.ordinal+1}} 张 · {{physicalCardState(card)}}</h3><p>芯片序列号 {{card.chipSerial}}</p><p>有效期 {{displayInstant(card.validFrom)}} 至 {{displayInstant(card.validUntil)}}</p><p v-if="card.voidedAt">整房处理时间 {{displayInstant(card.voidedAt)}}</p><p v-if="card.bindingError">关联错误代码 {{card.bindingError}}</p><RouterLink v-if="card.keyCardId&&command.roomStayId" :to="'/key-cards?stay='+command.roomStayId">核对房卡记录并补填卡面号</RouterLink></article>
<details><summary>操作核对编号</summary><p>{{command.id}}</p><p>桌位 {{command.deskId}} · 设备 {{command.deviceId}}</p></details>
</section></template>
<style scoped>.command-result,.physical-card{min-width:0}h2,h3,p,strong{overflow-wrap:anywhere}.physical-card{padding:.8rem 0;border-top:1px solid var(--line,#ddd)}.roster-heading{align-items:flex-start}</style>
