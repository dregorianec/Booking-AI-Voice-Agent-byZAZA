const YooKassa = require('yookassa');
const DB = require('./database.service');
const Logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');

class YookassaService {
    constructor() {
        this.cache = new Map();
    }

    async getClient(instanceId) {
        if (this.cache.has(instanceId)) {
            return this.cache.get(instanceId);
        }

        const instance = await DB.getInstance(instanceId);
        if (!instance || !instance.yookassaShopId || !instance.yookassaSecretKey) {
            throw new Error('ЮKassa не настроена для этого бизнеса. Укажите Shop ID и Secret Key в настройках.');
        }

        const client = new YooKassa({
            shopId: instance.yookassaShopId,
            secretKey: instance.yookassaSecretKey
        });

        this.cache.set(instanceId, client);
        return client;
    }

    async createPaymentLink(instanceId, chatId, amount, description) {
        try {
            const client = await this.getClient(instanceId);
            const idempotenceKey = uuidv4();

            const createPayload = {
                amount: {
                    value: amount.toFixed(2),
                    currency: 'RUB'
                },
                payment_method_data: {
                    type: 'bank_card'
                },
                confirmation: {
                    type: 'redirect',
                    return_url: 'https://wa.me' // Will redirect the user back to WA ideally
                },
                description: description || 'Оплата услуг',
                capture: true,
                metadata: {
                    instanceId: instanceId.toString(),
                    chatId: chatId
                }
            };

            const payment = await client.createPayment(createPayload, idempotenceKey);

            // Save to DB
            await DB.createPayment(payment.id, instanceId, chatId, amount, description, payment.status);

            Logger.success(`Создана платежная ссылка для ${chatId} (${instanceId}), сумма: ${amount}`);

            return {
                paymentId: payment.id,
                confirmationUrl: payment.confirmation.confirmation_url,
                status: payment.status
            };
        } catch (error) {
            Logger.error('Ошибка создания платежа ЮKassa:', error);
            throw error;
        }
    }
}

module.exports = new YookassaService();
