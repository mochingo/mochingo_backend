import type { Request, Response } from 'express';
import { sendSuccess } from '../../../utils/response.util.js';
import { categoryService, productService } from '../services/catalog.service.js';
import { customerService } from '../services/customer.service.js';
import { inventoryService } from '../services/inventory.service.js';
import { materialService } from '../services/material.service.js';
import { actorOf } from '../types/index.js';
import { bodyOf, queryOf } from '../validators/validate.js';

export const customerController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await customerService.list(actorOf(req), queryOf(req))),
    lookup: async (req: Request, res: Response) => sendSuccess(res, await customerService.lookup(queryOf(req).whatsapp)),
    get: async (req: Request, res: Response) => sendSuccess(res, await customerService.get(actorOf(req), req.params.id)),
    create: async (req: Request, res: Response) => sendSuccess(res, await customerService.create(actorOf(req), bodyOf(req)), 'Customer added', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await customerService.update(actorOf(req), req.params.id, bodyOf(req)), 'Customer updated'),
};

export const categoryController = {
    list: async (_req: Request, res: Response) => sendSuccess(res, await categoryService.list()),
    create: async (req: Request, res: Response) => sendSuccess(res, await categoryService.create(actorOf(req), bodyOf(req)), 'Category added', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await categoryService.update(actorOf(req), req.params.id, bodyOf(req)), 'Category updated'),
    remove: async (req: Request, res: Response) => sendSuccess(res, await categoryService.remove(actorOf(req), req.params.id), 'Category deleted'),
};

export const productController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await productService.list(queryOf(req))),
    get: async (req: Request, res: Response) => sendSuccess(res, await productService.get(req.params.id)),
    create: async (req: Request, res: Response) => sendSuccess(res, await productService.create(actorOf(req), bodyOf(req)), 'Product added', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await productService.update(actorOf(req), req.params.id, bodyOf(req)), 'Product updated'),
    remove: async (req: Request, res: Response) => sendSuccess(res, await productService.remove(actorOf(req), req.params.id), 'Product deleted'),
    addVariant: async (req: Request, res: Response) => sendSuccess(res, await productService.addVariant(actorOf(req), req.params.id, bodyOf(req)), 'Variant added', 201),
    updateVariant: async (req: Request, res: Response) =>
        sendSuccess(res, await productService.updateVariant(actorOf(req), req.params.id, req.params.variantId, bodyOf(req)), 'Variant updated'),
    removeVariant: async (req: Request, res: Response) => sendSuccess(res, await productService.removeVariant(actorOf(req), req.params.id, req.params.variantId), 'Variant deleted'),
};

export const materialController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await materialService.list(queryOf(req))),
    movements: async (req: Request, res: Response) => sendSuccess(res, await materialService.movements(actorOf(req), queryOf(req))),
    create: async (req: Request, res: Response) => sendSuccess(res, await materialService.create(actorOf(req), bodyOf(req)), 'Raw material added', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await materialService.update(actorOf(req), req.params.id, bodyOf(req)), 'Raw material updated'),
    change: async (req: Request, res: Response) => sendSuccess(res, await materialService.change(actorOf(req), req.params.id, bodyOf(req)), 'Stock updated', 201),
};

export const inventoryController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await inventoryService.list(queryOf(req))),
    movements: async (req: Request, res: Response) => sendSuccess(res, await inventoryService.movements(queryOf(req))),
    change: async (req: Request, res: Response) => sendSuccess(res, await inventoryService.change(actorOf(req), req.params.variantId, bodyOf(req)), 'Stock updated', 201),
};
