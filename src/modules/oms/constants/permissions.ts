/** Every permission an admin can switch on or off. The admin role always has all of them. */
export const PERMISSIONS = {
    'dashboard.view': { group: 'Dashboard', label: 'View the dashboard' },
    'customers.view': { group: 'Customers', label: 'View customers' },
    'customers.manage': { group: 'Customers', label: 'Create and edit customers' },
    'products.view': { group: 'Products', label: 'View products' },
    'products.manage': { group: 'Products', label: 'Create, edit and delete products and categories' },
    'inventory.view': { group: 'Inventory', label: 'View stock and stock history' },
    'inventory.adjust': { group: 'Inventory', label: 'Add and adjust stock, inspect returned goods' },
    'inventory.oversell': { group: 'Inventory', label: 'Pack an order without enough stock' },
    'orders.view': { group: 'Orders', label: 'View orders assigned or available to them' },
    'orders.view_all': { group: 'Orders', label: 'View every order' },
    'orders.view_amounts': { group: 'Orders', label: 'See prices, totals and balances on orders' },
    'orders.create': { group: 'Orders', label: 'Create orders' },
    'orders.edit': { group: 'Orders', label: 'Edit order details, items and customisation' },
    'orders.assign': { group: 'Orders', label: 'Assign orders to employees' },
    'orders.update_status': { group: 'Orders', label: 'Move orders through the workflow' },
    'orders.pack': { group: 'Orders', label: 'Start packing, mark packed, add packing notes' },
    'orders.cancel': { group: 'Orders', label: 'Cancel orders and record returns' },
    'orders.override_status': { group: 'Orders', label: 'Override the normal status sequence' },
    'payments.view': { group: 'Payments', label: 'View payments' },
    'payments.create': { group: 'Payments', label: 'Record payments' },
    'payments.correct': { group: 'Payments', label: 'Correct and reverse payments' },
    'shipping.view': { group: 'Shipping', label: 'View shipping details' },
    'shipping.update': { group: 'Shipping', label: 'Update courier, tracking and delivery details' },
    'shipping.expense': { group: 'Shipping', label: 'See and enter actual courier expense' },
    'couriers.manage': { group: 'Shipping', label: 'Manage courier companies' },
    'reports.sales': { group: 'Reports', label: 'Sales report and sales totals' },
    'reports.orders': { group: 'Reports', label: 'Order report' },
    'reports.products': { group: 'Reports', label: 'Product-wise sales report' },
    'reports.shipping': { group: 'Reports', label: 'Shipping profit report' },
    'reports.incentives': { group: 'Reports', label: 'See incentive percentages and what each sales person earned' },
    'reports.export': { group: 'Reports', label: 'Export reports to CSV and Excel' },
    'activity.view': { group: 'Administration', label: 'View employee activity' },
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const ROLE_KEYS = ['admin', 'order_manager', 'packing_staff', 'all_rounder'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** Starting permissions, written once. After that the admin's edits win. */
export const DEFAULT_ROLES: { key: RoleKey; name: string; description: string; permissions: Permission[] }[] = [
    { key: 'admin', name: 'Admin', description: 'Full access to every module, employees and settings.', permissions: [...ALL_PERMISSIONS] },
    {
        key: 'order_manager',
        name: 'Order Manager',
        description: 'Handles customers, orders, payments and shipping.',
        permissions: [
            'dashboard.view', 'customers.view', 'customers.manage', 'products.view', 'inventory.view',
            'orders.view', 'orders.view_all', 'orders.view_amounts', 'orders.create', 'orders.edit', 'orders.assign',
            'orders.update_status', 'orders.pack', 'orders.cancel', 'payments.view', 'payments.create',
            'shipping.view', 'shipping.update', 'shipping.expense', 'reports.orders', 'reports.products',
        ],
    },
    {
        key: 'packing_staff',
        name: 'Packing Staff',
        description: 'Packs orders and updates packing status. Does not see prices.',
        permissions: ['orders.view', 'orders.pack', 'shipping.view'],
    },
    {
        /** Gives nothing by itself: everything is chosen for each person. */
        key: 'all_rounder',
        name: 'All-rounder',
        description: 'Does a bit of everything. You choose what this person can use.',
        permissions: [],
    },
];
