const axios = require('axios');
const Logger = require('../utils/logger');
const DB = require('./database.service');

class CRMService {
    async processLead(instanceConfig, clientData, leadStatus) {
        if (!instanceConfig || instanceConfig.crmIntegration === 'none' || !instanceConfig.crmIntegration) {
            return { success: true, message: 'CRM integration is disabled' };
        }

        try {
            if (instanceConfig.crmIntegration === 'amocrm') {
                return await this.sendLeadToAmoCRM(instanceConfig, clientData, leadStatus);
            } else if (instanceConfig.crmIntegration === 'bitrix24') {
                return await this.sendLeadToBitrix24(instanceConfig, clientData, leadStatus);
            } else {
                return { success: false, error: 'Unknown CRM type' };
            }
        } catch (error) {
            Logger.error(`Error processing CRM lead to ${instanceConfig.crmIntegration}:`, error.message);
            return { success: false, error: error.message };
        }
    }

    async sendLeadToAmoCRM(instanceConfig, clientData, leadStatus) {
        let { amoCrmDomain, amoCrmAccessToken } = instanceConfig;

        if (!amoCrmDomain || !amoCrmAccessToken) {
            throw new Error('AmoCRM settings are incomplete');
        }

        amoCrmDomain = amoCrmDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');

        const headers = {
            'Authorization': `Bearer ${amoCrmAccessToken}`,
            'Content-Type': 'application/json'
        };

        // Check if contact already exists in our DB
        if (clientData.crmContactId && clientData.crmLeadId) {
            // Update existing lead status via note
            try {
                const noteData = [{
                    note_type: 'common',
                    params: {
                        text: `Статус лида изменён на: ${leadStatus}`
                    }
                }];
                await axios.post(`https://${amoCrmDomain}/api/v4/leads/${clientData.crmLeadId}/notes`, noteData, { headers });
                Logger.success(`AmoCRM: Updated lead ${clientData.crmLeadId} with status ${leadStatus}`);
                return { success: true, leadId: clientData.crmLeadId, updated: true };
            } catch (err) {
                Logger.warn(`AmoCRM: Could not update existing lead, creating new: ${err.message}`);
            }
        }

        // 1. Create a contact
        const contactPayload = [{
            name: clientData.name || clientData.senderName || 'Unknown Contact',
            custom_fields_values: [
                {
                    field_code: 'PHONE',
                    values: [
                        { enum_code: 'MOB', value: clientData.chatId.replace('@c.us', '') }
                    ]
                }
            ]
        }];

        let contactId = null;
        try {
            const contactRes = await axios.post(`https://${amoCrmDomain}/api/v4/contacts`, contactPayload, { headers });
            contactId = contactRes.data._embedded.contacts[0].id;
        } catch (err) {
            Logger.error('AmoCRM Contact Creation Error:', err.response?.data || err.message);
            throw err;
        }

        // 2. Create a lead
        const leadRequestData = [{
            name: `Новая заявка WhatsApp: ${clientData.name || clientData.senderName}`,
            price: 0,
            _embedded: {
                contacts: [
                    { id: contactId }
                ]
            }
        }];

        const leadRes = await axios.post(`https://${amoCrmDomain}/api/v4/leads`, leadRequestData, { headers });
        const leadId = leadRes.data._embedded.leads[0].id;

        // Save CRM IDs back to our DB to avoid duplicates on next status change
        try {
            const idInstance = instanceConfig.id || clientData.instanceId;
            await DB.updateClientCrmIds(idInstance, clientData.chatId, String(contactId), String(leadId));
        } catch (e) {
            Logger.warn(`Could not save CRM IDs to DB: ${e.message}`);
        }

        Logger.success(`Successfully sent lead to AmoCRM. Lead ID: ${leadId}`);
        return { success: true, leadId };
    }

    async sendLeadToBitrix24(instanceConfig, clientData, leadStatus) {
        const { bitrix24WebhookUrl } = instanceConfig;

        if (!bitrix24WebhookUrl) {
            throw new Error('Bitrix24 Webhook URL is missing');
        }

        const baseUrl = bitrix24WebhookUrl.endsWith('/') ? bitrix24WebhookUrl : `${bitrix24WebhookUrl}/`;

        // Bitrix stage ID mapping approximation
        const bitrixStageMapping = {
            'new': 'NEW',
            'qualified': 'PREPARATION',
            'audit': 'EXECUTING',
            'offer': 'FINAL_INVOICE',
            'booked': 'WON',
            'junk': 'LOSE'
        };
        const stageId = bitrixStageMapping[leadStatus] || 'NEW';

        // Check if already exists
        if (clientData.crmContactId && clientData.crmLeadId) {
            try {
                await axios.post(`${baseUrl}crm.deal.update.json`, {
                    id: clientData.crmLeadId,
                    fields: {
                        STAGE_ID: stageId,
                        COMMENTS: `Статус изменён на: ${leadStatus}`
                    }
                });
                Logger.success(`Bitrix24: Updated deal ${clientData.crmLeadId} with status ${leadStatus} (Stage: ${stageId})`);
                return { success: true, dealId: clientData.crmLeadId, updated: true };
            } catch (err) {
                Logger.warn(`Bitrix24: Could not update existing deal, creating new: ${err.message}`);
            }
        }

        // 1. Create a contact
        const contactData = {
            fields: {
                NAME: clientData.name || clientData.senderName || 'Unknown Contact',
                PHONE: [{ "VALUE": clientData.chatId.replace('@c.us', ''), "VALUE_TYPE": "WORK" }],
                OPENED: "Y"
            }
        };

        let contactId = null;
        try {
            const contactRes = await axios.post(`${baseUrl}crm.contact.add.json`, contactData);
            if (contactRes.data.result) {
                contactId = contactRes.data.result;
            } else {
                throw new Error(JSON.stringify(contactRes.data));
            }
        } catch (err) {
            Logger.error('Bitrix24 Contact Creation Error:', err.response?.data || err.message);
            throw err;
        }

        // 2. Create a deal (lead)
        const dealData = {
            fields: {
                TITLE: `Новая заявка WhatsApp: ${clientData.name || clientData.senderName}`,
                CONTACT_ID: contactId,
                OPENED: "Y",
                COMMENTS: `Lead Status in CRM: ${leadStatus}`
            }
        };

        const dealRes = await axios.post(`${baseUrl}crm.deal.add.json`, dealData);
        let dealId = null;
        if (dealRes.data.result) {
            dealId = dealRes.data.result;

            // Save CRM IDs back to our DB
            try {
                const idInstance = instanceConfig.id || clientData.instanceId;
                await DB.updateClientCrmIds(idInstance, clientData.chatId, String(contactId), String(dealId));
            } catch (e) {
                Logger.warn(`Could not save CRM IDs to DB: ${e.message}`);
            }

            Logger.success(`Successfully sent deal to Bitrix24. Deal ID: ${dealId}`);
            return { success: true, dealId };
        } else {
            throw new Error(JSON.stringify(dealRes.data));
        }
    }
}

module.exports = new CRMService();
