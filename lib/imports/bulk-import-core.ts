import { db } from '@/lib/db';
import { importJobs, user, userLoyaltyPoints, products, stockMovements, orders, orderItems } from '@/lib/schema';
import { eq, and, sql, or, isNull } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { allScenarios } from '@/lib/fbr/saleTypes';
import { normalizeProvince, normalizeRegistrationType } from '@/lib/fbr/buyer';

export interface UserImportRow {
  name: string;
  email: string;
  phone: string;
  buyerNTNCNIC: string;
  buyerBusinessName: string;
  buyerProvince: string;
  buyerAddress: string;
  buyerRegistrationType: string;
}

export interface ProductImportRow {
  sku: string;
  unitPrice: string;
  priceIncludingTax?: string;
  description?: string;
  gstAmount?: string;
  gstPercentage?: string;
  hsCode?: string;
  stockQuantity?: string;
  serialNumber?: string;
  listNumber?: string;
  bcNumber?: string;
  lotNumber?: string;
  expiryDate?: string;
  uom?: string;
}

export interface OrderImportRow {
  customerPhone: string;
  customerName?: string;
  customerEmail?: string;
  orderNumber?: string; // Custom order ID for grouping items
  referenceInvoice?: string; // Stored on orders.invoiceRefNo
  scenarioId?: string; // FBR scenario, stored on orders.scenarioId
  buyerNTNCNIC?: string; // Stored on orders.buyerNTNCNIC (and the customer record when created)
  productSku: string;
  productName?: string;
  quantity?: string; // Made optional
  unitPrice?: string; // Made optional - This will contain price excluding tax
  taxAmount?: string;
  taxPercentage?: string;
  priceIncludingTax?: string;
  hsCode?: string;
  uom?: string;
  serialNumber?: string;
  listNumber?: string;
  bcNumber?: string;
  lotNumber?: string;
  expiryDate?: string;
  itemSerialNumber?: string;
  sroScheduleNumber?: string;
}

export interface ProcessingResult {
  successful: number;
  failed: number;
  errors: Array<{
    row: number;
    email?: string;
    identifier?: string; // Generic identifier (email for users, SKU for products)
    message: string;
  }>;
  successfulUsers?: Array<{
    id: string;
    name: string;
    email: string;
  }>;
  successfulProducts?: Array<{
    id: string;
    name: string;
    sku: string;
  }>;
  successfulOrders?: Array<{
    id: string;
    orderNumber: string; // Auto-generated order number
    customOrderNumberImport: string | null; // Original order number from CSV
    customerEmail: string;
    itemCount: number;
    rowNumbers: number[]; // Array of CSV row numbers for this order
  }>;
  // Detailed row-by-row processing report
  detailedReport?: Array<{
    row: number;
    status: 'success' | 'failed';
    action: string; // 'created_order' | 'added_to_order' | 'created_user' | 'created_product' | 'validation_error' | 'processing_error'
    data: {
      customerEmail?: string;
      customOrderNumber?: string;
      productSku?: string;
      productName?: string;
      quantity?: number;
      unitPrice?: number;
      taxAmount?: number;
      taxPercentage?: number;
      priceIncludingTax?: number;
      priceExcludingTax?: number;
      orderNumber?: string; // Final order number assigned
      orderId?: string;
      errorMessage?: string;
    };
  }>;
}


// Utility function to parse CSV for users
export function parseUserCSV(csvText: string): UserImportRow[] {
  const lines = csvText.split('\n').filter(line => line.trim());

  if (lines.length < 2) {
    throw new Error('CSV file must contain header and at least one data row');
  }

  // Parse header
  const header = lines[0].split(',').map(h => h.replace(/['"]/g, '').trim());
  console.log('📋 User CSV Headers found:', header);

  // Expected columns (case-insensitive)
  const columnMap = {
    'name': ['name', 'full name', 'user name'],
    'email': ['email', 'email address'],
    'phone': ['phone', 'phone number', 'mobile', 'mobile number'],
    'buyerNTNCNIC': ['buyer ntn or cnic', 'ntn', 'cnic', 'buyer ntn/cnic'],
    'buyerBusinessName': ['buyer business name', 'business name'],
    'buyerProvince': ['buyer province', 'province'],
    'buyerAddress': ['buyer address', 'address'],
    'buyerRegistrationType': ['buyer registration type', 'registration type']
  };

  // Map header indices
  const headerMap: Record<string, number> = {};
  Object.entries(columnMap).forEach(([key, variants]) => {
    const index = header.findIndex(h =>
      variants.some(variant => h.toLowerCase() === variant.toLowerCase())
    );
    if (index !== -1) {
      headerMap[key] = index;
      console.log(`✅ User: Mapped column "${key}" to header "${header[index]}" at index ${index}`);
    } else {
      console.log(`❌ User: Could not map column "${key}". Available headers:`, header.map(h => `"${h.toLowerCase()}"`));
    }
  });
  console.log('📊 User CSV Final headerMap:', headerMap);

  // Validate required columns
  if (headerMap.name === undefined || headerMap.email === undefined) {
    throw new Error('Required columns missing: Name and Email are required');
  }

  // Parse data rows
  const users: UserImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    if (!row.trim()) continue;

    // Simple CSV parser (handles basic quoted values)
    const values: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let j = 0; j < row.length; j++) {
      const char = row[j];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        values.push(current.trim().replace(/^["']|["']$/g, ''));
        current = '';
      } else {
        current += char;
      }
    }
    values.push(current.trim().replace(/^["']|["']$/g, ''));

    // Extract user data
    const userData: UserImportRow = {
      name: values[headerMap.name] || '',
      email: values[headerMap.email] || '',
      phone: values[headerMap.phone] || '',
      buyerNTNCNIC: values[headerMap.buyerNTNCNIC] || '',
      buyerBusinessName: values[headerMap.buyerBusinessName] || '',
      buyerProvince: values[headerMap.buyerProvince] || '',
      buyerAddress: values[headerMap.buyerAddress] || '',
      buyerRegistrationType: values[headerMap.buyerRegistrationType] || '',
    };

    // Debug logs (uncomment if needed)
    // console.log(`👤 User ${i}: Raw values:`, values);
    // console.log(`👤 User ${i}: Parsed data:`, userData);
    // console.log(`👤 User ${i}: HeaderMap:`, headerMap);
    users.push(userData);
  }

  return users;
}

// Utility function to parse CSV for products
export function parseProductCSV(csvText: string): ProductImportRow[] {
  const lines = csvText.split('\n').filter(line => line.trim());

  if (lines.length < 2) {
    throw new Error('CSV file must contain header and at least one data row');
  }

  // Parse header
  const header = lines[0].split(',').map(h => h.replace(/['"]/g, '').trim());
  console.log('📋 Product CSV Headers found:', header);
  console.log('📋 Expected template headers: SKU,Unit Price,Price Including Tax,Description,GST Amount,GST Percentage,HS Code,Stock Quantity,Serial Number,List Number,BC Number,Lot Number,Expiry Date,UOM');

  // Expected columns (case-insensitive)
  const columnMap = {
    'sku': ['sku', 'product sku', 'product_sku'],
    'unitPrice': ['unit price', 'price', 'product price'],
    'priceIncludingTax': ['price including tax', 'price_including_tax', 'inclusive price', 'price incl tax'],
    'description': ['description', 'product description', 'short description'],
    'gstAmount': ['gst amount', 'gst_amount', 'tax amount'],
    'gstPercentage': ['gst percentage', 'gst_percentage', 'tax percentage'],
    'hsCode': ['hs code', 'hs_code', 'hscode'],
    'stockQuantity': ['stock quantity', 'stock_quantity', 'quantity', 'qty'],
    'serialNumber': ['serial number', 'serial_number', 'serial no'],
    'listNumber': ['list number', 'list_number', 'list no'],
    'bcNumber': ['bc number', 'bc_number', 'bc no'],
    'lotNumber': ['lot number', 'lot_number', 'lot no'],
    'expiryDate': ['expiry date', 'expiry_date', 'expiration date'],
    'uom': ['uom', 'unit of measure', 'unit']
  };

  // Map header indices
  const headerMap: Record<string, number> = {};
  Object.entries(columnMap).forEach(([key, variants]) => {
    const index = header.findIndex(h =>
      variants.some(variant => h.toLowerCase() === variant.toLowerCase())
    );
    if (index !== -1) {
      headerMap[key] = index;
      console.log(`✅ Product: Mapped column "${key}" to header "${header[index]}" at index ${index}`);
    } else {
      console.log(`❌ Product: Could not map column "${key}". Available headers:`, header.map(h => `"${h.toLowerCase()}"`));
    }
  });
  console.log('📊 Product CSV Final headerMap:', headerMap);

  // Show which columns are missing
  const missingColumns = Object.keys(columnMap).filter(key => headerMap[key] === undefined);
  if (missingColumns.length > 0) {
    console.log('❌ Missing columns that could not be mapped:', missingColumns);
    console.log('💡 Make sure your CSV headers exactly match one of these variants for each field:');
    missingColumns.forEach(col => {
      console.log(`   ${col}: ${(columnMap as any)[col].join(', ')}`);
    });
  } else {
    console.log('✅ All expected columns were successfully mapped!');
  }

  // Validate required columns
  if (headerMap.sku === undefined || headerMap.unitPrice === undefined) {
    throw new Error('Required columns missing: SKU and Unit Price are required');
  }

  // Parse data rows
  const products: ProductImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    if (!row.trim()) continue;

    // Simple CSV parser (handles basic quoted values)
    const values: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let j = 0; j < row.length; j++) {
      const char = row[j];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        values.push(current.trim().replace(/^["']|["']$/g, ''));
        current = '';
      } else {
        current += char;
      }
    }
    values.push(current.trim().replace(/^["']|["']$/g, ''));

    // Extract product data
    const productData: ProductImportRow = {
      sku: values[headerMap.sku] || '',
      unitPrice: values[headerMap.unitPrice] || '',
      priceIncludingTax: values[headerMap.priceIncludingTax] || '',
      description: values[headerMap.description] || '',
      gstAmount: values[headerMap.gstAmount] || '',
      gstPercentage: values[headerMap.gstPercentage] || '',
      hsCode: values[headerMap.hsCode] || '',
      stockQuantity: values[headerMap.stockQuantity] || '',
      serialNumber: values[headerMap.serialNumber] || '',
      listNumber: values[headerMap.listNumber] || '',
      bcNumber: values[headerMap.bcNumber] || '',
      lotNumber: values[headerMap.lotNumber] || '',
      expiryDate: values[headerMap.expiryDate] || '',
      uom: values[headerMap.uom] || '',
    };

    // Debug log for first few rows
    if (i <= 3) {
      console.log(`🔍 Product Row ${i} extracted data:`, productData);
      console.log(`🔍 Product Row ${i} raw values:`, values);
      console.log(`🔍 Product Row ${i} header mapping:`, {
        sku: headerMap.sku,
        unitPrice: headerMap.unitPrice,
        priceIncludingTax: headerMap.priceIncludingTax,
        description: headerMap.description,
        gstAmount: headerMap.gstAmount,
        gstPercentage: headerMap.gstPercentage,
        hsCode: headerMap.hsCode,
        serialNumber: headerMap.serialNumber,
        listNumber: headerMap.listNumber,
        bcNumber: headerMap.bcNumber,
        lotNumber: headerMap.lotNumber,
        expiryDate: headerMap.expiryDate,
        uom: headerMap.uom
      });
    }

    products.push(productData);
  }

  return products;
}

// Utility function to parse CSV for orders
/**
 * Normalise a CSV scenario value to the "SN001" form used by the FBR scenario dropdowns.
 * Accepts "sn1", "SN01", "1", " SN018 " etc. Returns null for blank. Unknown IDs are kept
 * (the edit page shows them as a custom scenario) but logged.
 */
export function normalizeScenarioId(raw: string | undefined | null): string | null {
  const value = (raw || '').trim().toUpperCase();
  if (!value) return null;
  const match = value.match(/^(?:SN)?\s*(\d{1,3})$/);
  const normalized = match ? `SN${match[1].padStart(3, '0')}` : value;
  if (!(allScenarios as string[]).includes(normalized)) {
    console.warn(`⚠️ Scenario "${raw}" is not a known FBR scenario (${allScenarios[0]}–${allScenarios[allScenarios.length - 1]}); storing "${normalized}" as a custom scenario`);
  }
  return normalized;
}

export function parseOrderCSV(csvText: string): OrderImportRow[] {
  const lines = csvText.split('\n').filter(line => line.trim());

  if (lines.length < 2) {
    throw new Error('CSV file must contain header and at least one data row');
  }

  // Parse header
  // Strip a UTF-8 BOM (added by Excel's "CSV UTF-8" export) so the first header still matches
  const header = lines[0].replace(/^\uFEFF/, '').split(',').map(h => h.replace(/['"]/g, '').trim());
  console.log('📋 Order CSV Headers found:', header);

  // Expected columns (case-insensitive)
  const columnMap = {
    'customerPhone': ['customer phone', 'phone', 'customer_phone'],
    'customerName': ['customer name', 'name', 'customer_name'],
    'customerEmail': ['customer email', 'email', 'customer_email'],
    'orderNumber': ['order number', 'order_number', 'order id', 'order_id'],
    'referenceInvoice': ['reference invoice', 'reference_invoice', 'invoice ref', 'invoice ref no', 'invoice_ref_no', 'ref invoice', 'invoice reference', 'invoice ref number', 'reference number', 'reference no', 'reference', 'ref number', 'ref no'],
    'scenarioId': ['scenario', 'scenario id', 'scenario_id', 'fbr scenario', 'fbr scenario id'],
    'buyerNTNCNIC': ['buyer ntn or cnic', 'buyer ntn/cnic', 'buyer_ntn_cnic', 'ntn or cnic', 'ntn/cnic', 'ntn', 'cnic'],
    'productSku': ['product sku', 'sku', 'product_sku'],
    'productName': ['product name', 'product_name'],
    'quantity': ['quantity', 'qty'],
    'unitPrice': ['unit price', 'price', 'unit_price'],
    'taxAmount': ['tax amount', 'tax_amount'],
    'taxPercentage': ['tax percentage', 'tax_percentage'],
    'priceIncludingTax': ['price including tax', 'price_including_tax', 'inclusive price', 'price incl tax'],
    'hsCode': ['hs code', 'hs_code', 'hscode'],
    'uom': ['uom', 'unit of measure', 'unit'],
    'serialNumber': ['serial number', 'serial_number', 'serial no'],
    'listNumber': ['list number', 'list_number', 'list no'],
    'bcNumber': ['bc number', 'bc_number', 'bc no'],
    'lotNumber': ['lot number', 'lot_number', 'lot no'],
    'expiryDate': ['expiry date', 'expiry_date', 'expiration date'],
    'itemSerialNumber': ['item serial number', 'item_serial_number', 'item serial no'],
    'sroScheduleNumber': ['sro/schedule number', 'sro schedule number', 'sro_schedule_number', 'sro schedule no']
  };

  // Map header indices
  const headerMap: Record<string, number> = {};
  Object.entries(columnMap).forEach(([key, variants]) => {
    const index = header.findIndex(h =>
      variants.some(variant => h.toLowerCase() === variant.toLowerCase())
    );
    if (index !== -1) {
      headerMap[key] = index;
      console.log(`✅ Order: Mapped column "${key}" to header "${header[index]}" at index ${index}`);
    } else {
      console.log(`❌ Order: Could not map column "${key}". Available headers:`, header.map(h => `"${h.toLowerCase()}"`));
    }
  });
  console.log('📊 Order CSV Final headerMap:', headerMap);

  // Validate required columns
  if (headerMap.customerPhone === undefined || headerMap.productSku === undefined) {
    throw new Error('Required columns missing: Customer Phone and Product SKU are required');
  }

  // Parse data rows
  const orderRows: OrderImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    if (!row.trim()) continue;

    // Simple CSV parser (handles basic quoted values)
    const values: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let j = 0; j < row.length; j++) {
      const char = row[j];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        values.push(current.trim().replace(/^["']|["']$/g, ''));
        current = '';
      } else {
        current += char;
      }
    }
    values.push(current.trim().replace(/^["']|["']$/g, ''));

    // Extract order data
    const orderData: OrderImportRow = {
      customerPhone: values[headerMap.customerPhone] || '',
      customerName: values[headerMap.customerName] || '',
      customerEmail: values[headerMap.customerEmail] || '',
      orderNumber: values[headerMap.orderNumber] || '',
      referenceInvoice: values[headerMap.referenceInvoice] || '',
      scenarioId: values[headerMap.scenarioId] || '',
      buyerNTNCNIC: values[headerMap.buyerNTNCNIC] || '',
      productSku: values[headerMap.productSku] || '',
      productName: values[headerMap.productName] || '',
      quantity: values[headerMap.quantity] || '',
      unitPrice: values[headerMap.unitPrice] || '',
      taxAmount: values[headerMap.taxAmount] || '',
      taxPercentage: values[headerMap.taxPercentage] || '',
      priceIncludingTax: values[headerMap.priceIncludingTax] || '',
      hsCode: values[headerMap.hsCode] || '',
      uom: values[headerMap.uom] || '',
      serialNumber: values[headerMap.serialNumber] || '',
      listNumber: values[headerMap.listNumber] || '',
      bcNumber: values[headerMap.bcNumber] || '',
      lotNumber: values[headerMap.lotNumber] || '',
      expiryDate: values[headerMap.expiryDate] || '',
      itemSerialNumber: values[headerMap.itemSerialNumber] || '',
      sroScheduleNumber: values[headerMap.sroScheduleNumber] || '',
    };

    // Debug log for first few rows
    if (i <= 3) {
      console.log(`🔍 Order Row ${i} extracted data:`, orderData);
    }

    orderRows.push(orderData);
  }

  return orderRows;
}


// Validate user data
function validateUser(userData: UserImportRow): string | null {
  if (!userData.name?.trim()) {
    return 'Name is required';
  }

  if (!userData.email?.trim()) {
    return 'Email is required';
  }

  // Basic email validation
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(userData.email)) {
    return 'Invalid email format';
  }

  // user.phone is varchar(20); fail the row with a clear message instead of a MySQL "Data too long" error
  if (userData.phone && userData.phone.trim().length > 20) {
    return 'Phone must be 20 characters or fewer';
  }

  return null;
}

// Validate product data
function validateProduct(productData: ProductImportRow): string | null {
  if (!productData.sku?.trim()) {
    return 'SKU is required';
  }

  if (!productData.unitPrice?.trim()) {
    return 'Unit Price is required';
  }

  // Validate price is a valid number
  const price = parseFloat(productData.unitPrice);
  if (isNaN(price) || price < 0) {
    return 'Unit Price must be a valid positive number';
  }

  return null;
}

// Helper function to parse numeric values by removing commas
function parseNumericValue(value: string | undefined | null): number | null {
  if (!value || value.trim() === '') {
    return null;
  }
  // Remove commas from the value before parsing
  const cleanedValue = value.replace(/,/g, '');
  const parsed = parseFloat(cleanedValue);
  return isNaN(parsed) ? null : parsed;
}

// Validate order data
function validateOrder(orderData: OrderImportRow): string | null {
  // Either Customer Phone OR Customer Name must be provided
  const hasPhone = orderData.customerPhone?.trim();
  const hasName = orderData.customerName?.trim();

  if (!hasPhone && !hasName) {
    return 'Either Customer Phone or Customer Name is required';
  }

  // If phone is provided, validate it
  if (hasPhone) {
    const phoneRegex = /\d{7,}/;
    if (!phoneRegex.test(orderData.customerPhone.replace(/[^\d]/g, ''))) {
      return 'Invalid phone format - must contain at least 7 digits';
    }
  }

  if (!orderData.productSku?.trim()) {
    return 'Product SKU is required';
  }

  // Quantity is now optional
  if (orderData.quantity?.trim()) {
    const quantity = parseInt(orderData.quantity);
    if (isNaN(quantity) || quantity <= 0) {
      return 'Quantity must be a valid positive number when provided';
    }
  }

  // Unit Price is now optional
  if (orderData.unitPrice?.trim()) {
    const price = parseFloat(orderData.unitPrice);
    if (isNaN(price) || price < 0) {
      return 'Unit Price must be a valid positive number when provided';
    }
  }

  return null;
}

// Process users in chunks
export async function processUserChunk(
  users: UserImportRow[],
  tenantId: string,
  startIndex: number
): Promise<ProcessingResult> {
  console.log(`👥 Processing ${users.length} users for tenant: ${tenantId}`);

  const result: ProcessingResult = {
    successful: 0,
    failed: 0,
    errors: [],
    successfulUsers: []
  };

  for (let i = 0; i < users.length; i++) {
    const userData = users[i];
    const globalRowIndex = startIndex + i + 1; // +1 for header row

    try {
      // Validate user data
      // console.log(`🔍 Validating user ${globalRowIndex}:`, userData);
      const validationError = validateUser(userData);
      if (validationError) {
        console.log(`❌ Validation failed for user ${globalRowIndex}: ${validationError}`);
        result.errors.push({
          row: globalRowIndex,
          email: userData.email || 'N/A',
          identifier: userData.email || userData.name || 'N/A',
          message: validationError
        });
        result.failed++;
        continue;
      }
      // console.log(`✅ Validation passed for user ${globalRowIndex}`);

      // Create new user ID
      const newUserId = uuidv4();

      // Normalise the row once: blank cells become null, and province / registration type are
      // mapped to the canonical dropdown values (e.g. "kpk" -> "Khyber Pakhtunkhwa (KPK)")
      const name = userData.name.trim();
      const email = userData.email.toLowerCase().trim();
      const buyerFields: Record<string, string | null> = {
        phone: userData.phone?.trim() || null,
        buyerNTNCNIC: userData.buyerNTNCNIC?.trim() || null,
        buyerBusinessName: userData.buyerBusinessName?.trim() || null,
        buyerProvince: normalizeProvince(userData.buyerProvince),
        buyerAddress: userData.buyerAddress?.trim() || null,
        buyerRegistrationType: normalizeRegistrationType(userData.buyerRegistrationType),
      };

      // Create new user object with original email
      const newUser = {
        id: newUserId,
        tenantId,
        name,
        email,
        userType: 'customer',
        ...buyerFields,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      // Try to insert new user first, handle duplicate email case
      try {
        await db.insert(user).values(newUser);
        console.log(`✅ New user inserted successfully: ${userData.email}`);

        // Initialize loyalty points for the new user
        await db.insert(userLoyaltyPoints).values({
          id: uuidv4(),
          userId: newUserId,
          totalPointsEarned: 0,
          totalPointsRedeemed: 0,
          availablePoints: 0,
          pendingPoints: 0,
          pointsExpiringSoon: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        result.successful++;
        result.successfulUsers!.push({
          id: newUserId,
          name: userData.name.trim(),
          email: userData.email.toLowerCase().trim()
        });

      } catch (insertError: any) {
        // Check if this is specifically our tenant-email unique constraint
        const isTenantEmailDuplicate = insertError.code === 'ER_DUP_ENTRY' &&
          insertError.message?.includes('user_email_tenant_unique');

        if (isTenantEmailDuplicate) {
          console.log(`🔄 User with email ${userData.email} already exists in this tenant, updating...`);

          // Update the existing user with the non-empty CSV values only, so a blank cell never
          // erases data the customer already has (same rule as the order-edit sync)
          try {
            const updateData: Record<string, string> = { name };
            for (const [key, value] of Object.entries(buyerFields)) {
              if (value) updateData[key] = value;
            }
            await db.update(user)
              .set({ ...updateData, updatedAt: new Date() })
              .where(and(
                eq(user.email, email),
                eq(user.tenantId, tenantId)
              ));

            // Get the existing user ID for response
            const existingUser = await db.select({ id: user.id })
              .from(user)
              .where(and(
                eq(user.email, userData.email.toLowerCase().trim()),
                eq(user.tenantId, tenantId)
              ))
              .limit(1);

            console.log(`✅ User updated successfully: ${userData.email}`);

            result.successful++;
            result.successfulUsers!.push({
              id: existingUser[0]?.id || newUserId,
              name: userData.name.trim(),
              email: userData.email.toLowerCase().trim()
            });

          } catch (updateError: any) {
            console.error(`💥 Error updating existing user ${userData.email}:`, {
              message: updateError.message,
              code: updateError.code,
              sqlState: updateError.sqlState,
              errno: updateError.errno
            });

            result.errors.push({
              row: globalRowIndex,
              email: userData.email,
              identifier: userData.email || userData.name || 'N/A',
              message: `Failed to update existing user: ${updateError.message}`
            });
            result.failed++;
          }
        } else {
          console.error(`💥 Error inserting new user ${userData.email}:`, {
            message: insertError.message,
            code: insertError.code,
            sqlState: insertError.sqlState,
            errno: insertError.errno
          });

          result.errors.push({
            row: globalRowIndex,
            email: userData.email,
            identifier: userData.email || userData.name || 'N/A',
            message: `Database error: ${insertError.message}`
          });
          result.failed++;
        }
      }

    } catch (error: any) {
      result.errors.push({
        row: globalRowIndex,
        email: userData.email || 'N/A',
        identifier: userData.email || userData.name || 'N/A',
        message: error.message || 'Unknown error occurred'
      });
      result.failed++;
    }
  }

  return result;
}

// Process products in chunks
export async function processProductChunk(
  productRows: ProductImportRow[],
  tenantId: string,
  startIndex: number
): Promise<ProcessingResult> {
  console.log(`🛒 Processing ${productRows.length} products for tenant: ${tenantId}`);

  const result: ProcessingResult = {
    successful: 0,
    failed: 0,
    errors: [],
    successfulProducts: []
  };

  for (let i = 0; i < productRows.length; i++) {
    const productData = productRows[i];
    const globalRowIndex = startIndex + i + 1; // +1 for header row

    // Special debug for first row
    if (globalRowIndex === 1) {
      console.log('🔍 FIRST ROW DEBUG:', {
        rowIndex: globalRowIndex,
        productData: JSON.stringify(productData, null, 2),
        sku: productData.sku,
        unitPrice: productData.unitPrice,
        description: productData.description
      });
    }

    try {
      // Validate product data
      const validationError = validateProduct(productData);
      if (validationError) {
        console.log(`❌ Validation failed for row ${globalRowIndex}:`, validationError);
        result.errors.push({
          row: globalRowIndex,
          identifier: productData.sku || 'N/A',
          message: validationError
        });
        result.failed++;
        continue;
      }

      // NOTE: Allow duplicate SKUs during import. We no longer skip rows if a
      // product with the same SKU exists. Slugs remain unique per record.

      // Create new product with only the 14 specified fields
      const newProductId = uuidv4();
      const price = parseFloat(productData.unitPrice);

      // Parse price fields for the new mapping requirements
      const priceExcludingTax = parseFloat(productData.unitPrice); // Unit Price -> price_excluding_tax
      const priceIncludingTax = productData.priceIncludingTax && productData.priceIncludingTax.trim() !== '' ? parseFloat(productData.priceIncludingTax) : null; // Price Including Tax -> price_including_tax

      // Parse GST fields
      const gstAmount = productData.gstAmount && productData.gstAmount.trim() !== '' ? parseFloat(productData.gstAmount) : null;
      const gstPercentage = productData.gstPercentage && productData.gstPercentage.trim() !== '' ? parseFloat(productData.gstPercentage) : null;

      // Parse stock quantity
      const stockQuantity = productData.stockQuantity ? parseInt(productData.stockQuantity) : 0;

      // Parse expiry date
      let expiryDate = null;
      if (productData.expiryDate) {
        try {
          const parsedDate = new Date(productData.expiryDate);
          if (!isNaN(parsedDate.getTime())) {
            // Format as YYYY-MM-DD for database
            expiryDate = parsedDate.toISOString().split('T')[0];
          }
        } catch {
          expiryDate = null;
        }
      }

      // Debug: Log the parsed values from CSV
      console.log(`🔍 DEBUG: Parsed CSV values for ${productData.sku}:`, {
        gstAmount: gstAmount,
        gstPercentage: gstPercentage,
        hsCode: productData.hsCode,
        serialNumber: productData.serialNumber,
        listNumber: productData.listNumber,
        bcNumber: productData.bcNumber,
        lotNumber: productData.lotNumber,
        expiryDate: expiryDate,
        uom: productData.uom,
        rawExpiryDate: productData.expiryDate
      });

      // DEBUG: Log parsed values for first few products
      if (globalRowIndex <= 3) {
        console.log(`🔍 Parsed values for row ${globalRowIndex}:`, {
          gstAmount,
          gstPercentage,
          serialNumber: productData.serialNumber,
          uom: productData.uom
        });
      }

      const newProduct = {
        id: newProductId,
        tenantId,
        name: productData.description?.trim() || productData.sku.trim(),
        slug: `${productData.sku.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')}-${newProductId.substring(0, 8)}`,
        description: productData.description?.trim() || null,
        sku: productData.sku.trim(),
        price: price.toFixed(2),
        // GST fields from CSV mapped to correct database columns
        taxAmount: gstAmount !== null ? gstAmount.toFixed(2) : '0.00',  // GST Amount -> tax_amount (default to '0.00' not null)
        taxPercentage: gstPercentage !== null ? gstPercentage.toFixed(2) : '0.00',  // GST Percentage -> tax_percentage (default to '0.00' not null)
        // HS Code mapped to correct database column
        hsCode: productData.hsCode && productData.hsCode.trim() !== '' ? productData.hsCode.trim() : null,  // HS Code -> hs_code
        // Stock Quantity will be handled separately via stock movements
        // Inventory tracking fields mapped to correct database columns
        serialNumber: productData.serialNumber && productData.serialNumber.trim() !== '' ? productData.serialNumber.trim() : null,  // Serial Number -> serial_number
        listNumber: productData.listNumber && productData.listNumber.trim() !== '' ? productData.listNumber.trim() : null,  // List Number -> list_number
        bcNumber: productData.bcNumber && productData.bcNumber.trim() !== '' ? productData.bcNumber.trim() : null,  // BC Number -> bc_number
        lotNumber: productData.lotNumber && productData.lotNumber.trim() !== '' ? productData.lotNumber.trim() : null,  // Lot Number -> lot_number
        expiryDate: expiryDate,  // Expiry Date -> expiry_date (stored as YYYY-MM-DD string)
        // UOM mapped to correct database column
        uom: productData.uom && productData.uom.trim() !== '' ? productData.uom.trim() : null,  // UOM -> uom
        // Default required fields
        isActive: true,
        productType: 'simple',
        stockManagementType: 'quantity',
        createdAt: new Date(),
        updatedAt: new Date(),
        // Set other fields to null/defaults
        shortDescription: null,
        comparePrice: null,
        costPrice: null,
        images: null,
        banner: null,
        categoryId: null,
        subcategoryId: null,
        supplierId: null,
        tags: null,
        weight: null,
        dimensions: null,
        isFeatured: false,
        isDigital: false,
        requiresShipping: true,
        taxable: gstAmount || gstPercentage ? true : false,
        priceIncludingTax: priceIncludingTax !== null ? priceIncludingTax.toFixed(2) : '0.00',  // Price Including Tax -> price_including_tax
        priceExcludingTax: priceExcludingTax.toFixed(2),  // Unit Price -> price_excluding_tax
        extraTax: null,
        furtherTax: null,
        fedPayableTax: null,
        discount: null,
        metaTitle: null,
        metaDescription: null,
        variationAttributes: null,
        pricePerUnit: null,
        baseWeightUnit: 'grams',
        thc: null,
        cbd: null,
        difficulty: null,
        floweringTime: null,
        yieldAmount: null,
      };

      // Insert product with fallback for missing columns
      try {
        console.log(`🔄 Attempting to insert product: ${newProduct.name} (SKU: ${newProduct.sku})`);
        console.log('🔍 Product CSV data received:', {
          unitPrice: productData.unitPrice,
          priceIncludingTax: productData.priceIncludingTax,
          gstAmount: productData.gstAmount,
          gstPercentage: productData.gstPercentage,
          hsCode: productData.hsCode,
          serialNumber: productData.serialNumber,
          listNumber: productData.listNumber,
          bcNumber: productData.bcNumber,
          lotNumber: productData.lotNumber,
          expiryDate: productData.expiryDate,
          uom: productData.uom
        });
        console.log('🔍 Product database values being inserted:', {
          price: newProduct.price,
          priceIncludingTax: newProduct.priceIncludingTax,
          priceExcludingTax: newProduct.priceExcludingTax,
          taxAmount: newProduct.taxAmount,
          taxPercentage: newProduct.taxPercentage,
          hsCode: newProduct.hsCode,
          serialNumber: newProduct.serialNumber,
          listNumber: newProduct.listNumber,
          bcNumber: newProduct.bcNumber,
          lotNumber: newProduct.lotNumber,
          expiryDate: newProduct.expiryDate,
          uom: newProduct.uom,
          sku: newProduct.sku,
          name: newProduct.name
        });

        console.log('🔍 All product fields being inserted:', Object.keys(newProduct));

        // Debug: Log the exact values being inserted
        console.log(`🔍 DEBUG: Inserting product with values:`, {
          name: newProduct.name,
          sku: newProduct.sku,
          price: newProduct.price,
          taxAmount: newProduct.taxAmount,
          taxPercentage: newProduct.taxPercentage,
          hsCode: newProduct.hsCode,
          serialNumber: newProduct.serialNumber,
          listNumber: newProduct.listNumber,
          bcNumber: newProduct.bcNumber,
          lotNumber: newProduct.lotNumber,
          expiryDate: newProduct.expiryDate,
          uom: newProduct.uom,
        });

        // DEBUG: Log critical values for first few products
        if (globalRowIndex <= 3) {
          console.log(`🔥 About to insert product ${globalRowIndex}:`, {
            sku: productData.sku,
            taxAmount: newProduct.taxAmount,
            serialNumber: newProduct.serialNumber,
            hsCode: newProduct.hsCode,
            uom: newProduct.uom
          });
        }

        // Try to insert with all new fields first
        try {
          await db.insert(products).values(newProduct);
          console.log(`✅ Product inserted successfully with all fields: ${newProduct.name} (SKU: ${newProduct.sku})`);
        } catch (newFieldsError: any) {
          console.error(`❌ Product insertion with new fields failed:`, {
            message: newFieldsError.message,
            code: newFieldsError.code,
            errno: newFieldsError.errno,
            sqlState: newFieldsError.sqlState,
            sqlMessage: newFieldsError.sqlMessage
          });

          // Store the error in the result for debugging
          result.errors.push({
            row: globalRowIndex,
            identifier: productData.sku || 'N/A',
            message: `Database insertion failed: ${newFieldsError.message} (Code: ${newFieldsError.code}, Errno: ${newFieldsError.errno})`
          });

          // If new fields cause error (columns don't exist), try without them
          if (newFieldsError.code === 'ER_BAD_FIELD_ERROR' || newFieldsError.errno === 1054) {
            console.log(`⚠️ Column doesn't exist error detected, inserting with basic fields: ${newProduct.name} (SKU: ${newProduct.sku})`);

            // Create basic product without the new fields
            const basicProduct = {
              id: newProduct.id,
              tenantId: newProduct.tenantId,
              name: newProduct.name,
              slug: newProduct.slug,
              description: newProduct.description,
              sku: newProduct.sku,
              price: newProduct.price,
              isActive: newProduct.isActive,
              productType: newProduct.productType,
              stockManagementType: newProduct.stockManagementType,
              createdAt: newProduct.createdAt,
              updatedAt: newProduct.updatedAt,
              shortDescription: newProduct.shortDescription,
              comparePrice: newProduct.comparePrice,
              costPrice: newProduct.costPrice,
              images: newProduct.images,
              banner: newProduct.banner,
              categoryId: newProduct.categoryId,
              subcategoryId: newProduct.subcategoryId,
              supplierId: newProduct.supplierId,
              tags: newProduct.tags,
              weight: newProduct.weight,
              dimensions: newProduct.dimensions,
              isFeatured: newProduct.isFeatured,
              isDigital: newProduct.isDigital,
              requiresShipping: newProduct.requiresShipping,
              taxable: newProduct.taxable,
              priceIncludingTax: newProduct.priceIncludingTax,
              priceExcludingTax: newProduct.priceExcludingTax,
              extraTax: newProduct.extraTax,
              furtherTax: newProduct.furtherTax,
              fedPayableTax: newProduct.fedPayableTax,
              discount: newProduct.discount,
              metaTitle: newProduct.metaTitle,
              metaDescription: newProduct.metaDescription,
              variationAttributes: newProduct.variationAttributes,
              pricePerUnit: newProduct.pricePerUnit,
              baseWeightUnit: newProduct.baseWeightUnit,
              thc: newProduct.thc,
              cbd: newProduct.cbd,
              difficulty: newProduct.difficulty,
              floweringTime: newProduct.floweringTime,
              yieldAmount: newProduct.yieldAmount
            };

            await db.insert(products).values(basicProduct);
            console.log(`✅ Product inserted successfully with basic fields: ${newProduct.name} (SKU: ${newProduct.sku})`);
            console.log(`⚠️ Note: The following fields were not saved due to missing database columns: GST Amount, GST Percentage, HS Code, Serial Number, List Number, BC Number, Lot Number, Expiry Date, UOM`);
          } else {
            console.error(`❌ Product insertion failed with unexpected error:`, {
              message: newFieldsError.message,
              code: newFieldsError.code,
              errno: newFieldsError.errno
            });
            throw newFieldsError;
          }
        }

        // Create stock movement entry if stock quantity is provided
        if (stockQuantity > 0) {
          const stockMovementId = uuidv4();
          const inventoryId = uuidv4(); // Create inventory ID for this movement

          const stockMovementEntry = {
            id: stockMovementId,
            tenantId: tenantId,
            inventoryId: inventoryId,
            productId: newProductId,
            variantId: null, // No variant for simple products
            movementType: 'in', // Stock coming in
            quantity: stockQuantity,
            previousQuantity: 0, // Starting from 0
            newQuantity: stockQuantity, // New total quantity
            weightQuantity: '0.00',
            previousWeightQuantity: '0.00',
            newWeightQuantity: '0.00',
            reason: 'Product Import - Initial Stock',
            notes: `Initial stock set during bulk product import from CSV`,
            processedBy: 'system', // Import system user
            createdAt: new Date(),
          };

          await db.insert(stockMovements).values(stockMovementEntry);
          console.log(`✅ Stock movement created: ${stockQuantity} units for ${newProduct.sku}`);
        }

      } catch (insertError: any) {
        console.error(`❌ Failed to insert product: ${newProduct.name} (SKU: ${newProduct.sku})`);
        console.error('Database error details:', {
          message: insertError.message,
          code: insertError.code,
          errno: insertError.errno
        });

        throw insertError;
      }

      result.successful++;
      result.successfulProducts!.push({
        id: newProductId,
        name: productData.description?.trim() || productData.sku.trim(), // Use description as name, fallback to SKU
        sku: productData.sku.trim()
      });

    } catch (error: any) {
      result.errors.push({
        row: globalRowIndex,
        identifier: productData.sku || 'N/A',
        message: error.message || 'Unknown error occurred'
      });
      result.failed++;
    }
  }

  return result;
}

// Process orders in chunks - creates orders with user/product matching logic
export async function processOrderChunk(
  orderRows: OrderImportRow[],
  tenantId: string,
  startIndex: number
): Promise<ProcessingResult> {
  console.log(`📦 Processing ${orderRows.length} orders for tenant: ${tenantId}`);

  const result: ProcessingResult = {
    successful: 0,
    failed: 0,
    errors: [],
    successfulOrders: [],
    detailedReport: []
  };

  // Group orders by customer identifier + order number to create proper orders
  // Use phone if available, otherwise use customer name as identifier
  const ordersByKey = new Map<string, OrderImportRow[]>();
  orderRows.forEach((orderRow, index) => {
    const phone = orderRow.customerPhone?.trim() || '';
    const customerName = orderRow.customerName?.trim() || '';
    const orderNumber = orderRow.orderNumber?.trim();

    // Create customer identifier: prefer phone, fallback to customer name
    const customerIdentifier = phone || customerName || `unknown-${startIndex + index + 1}`;

    // Create unique key: if orderNumber exists, use identifier+orderNumber, otherwise use identifier+auto-increment
    let orderKey: string;
    if (orderNumber) {
      orderKey = `${customerIdentifier}|${orderNumber}`;
    } else {
      // If no order number provided, each row becomes a separate order (for backward compatibility)
      orderKey = `${customerIdentifier}|auto-${startIndex + index + 1}`;
    }

    console.log(`🔍 Order grouping: phone="${phone}", name="${customerName}", identifier="${customerIdentifier}", key="${orderKey}"`);

    if (!ordersByKey.has(orderKey)) {
      ordersByKey.set(orderKey, []);
    }
    ordersByKey.get(orderKey)!.push({ ...orderRow, globalRowIndex: startIndex + index + 1 } as any);
  });

  console.log(`📦 Grouped ${orderRows.length} rows into ${ordersByKey.size} orders`);

  for (const [orderKey, customerOrders] of ordersByKey) {
    const customerIdentifier = orderKey.split('|')[0]; // Extract customer identifier from key
    const firstOrder = customerOrders[0];
    const customerPhone = firstOrder.customerPhone?.trim() || '';
    const customerName = firstOrder.customerName?.trim() || '';

    console.log(`🔍 Processing order group: identifier="${customerIdentifier}", phone="${customerPhone}", name="${customerName}"`);

    try {
      // Find or create user
      let customerId: string;
      let existingUser: any[] = [];
      // Buyer fields carried from the customer record onto the order (same as the add-order form)
      const buyerColumns = {
        buyerNTNCNIC: user.buyerNTNCNIC,
        buyerBusinessName: user.buyerBusinessName,
        buyerProvince: user.buyerProvince,
        buyerAddress: user.buyerAddress,
        buyerRegistrationType: user.buyerRegistrationType,
      };
      // (customerOrders[0] is used directly: a block-scoped `firstOrder` is declared further down in this try block)
      const csvBuyerNTNCNIC = customerOrders[0].buyerNTNCNIC?.trim() || null;
      // First non-empty reference among the order's rows (it may be filled on any row of the order)
      const csvReferenceInvoice = customerOrders.map(row => row.referenceInvoice?.trim()).find(Boolean) || null;
      const csvScenarioId = normalizeScenarioId(customerOrders[0].scenarioId);

      // First try to find by phone if phone is provided
      if (customerPhone) {
        console.log(`🔍 Searching for user by phone: "${customerPhone}"`);
        existingUser = await db.select({ id: user.id, email: user.email, name: user.name, ...buyerColumns })
          .from(user)
          .where(and(
            eq(user.phone, customerPhone),
            eq(user.tenantId, tenantId)
          ))
          .limit(1);

        if (existingUser.length > 0) {
          console.log(`✅ Found existing user by phone: "${customerPhone}"`);
        }
      }

      // If no user found by phone, try to find by customer name (if provided)
      if (existingUser.length === 0 && customerName) {
        console.log(`🔍 Searching for user by name: "${customerName}" (phone search ${customerPhone ? 'failed' : 'skipped - no phone provided'})`);

        // First try exact match (case-sensitive)
        existingUser = await db.select({ id: user.id, email: user.email, name: user.name, ...buyerColumns })
          .from(user)
          .where(and(
            eq(user.name, customerName),
            eq(user.tenantId, tenantId)
          ))
          .limit(1);

        if (existingUser.length > 0) {
          console.log(`✅ Found existing user by exact name match: "${customerName}" -> User: ${existingUser[0].name}`);
        } else {
          // Try case-insensitive search using SQL LOWER function
          console.log(`🔍 Exact name match failed, trying case-insensitive search for: "${customerName}"`);
          existingUser = await db.select({ id: user.id, email: user.email, name: user.name, ...buyerColumns })
            .from(user)
            .where(and(
              sql`LOWER(${user.name}) = LOWER(${customerName})`,
              eq(user.tenantId, tenantId)
            ))
            .limit(1);

          if (existingUser.length > 0) {
            console.log(`✅ Found existing user by case-insensitive name match: "${customerName}" -> User: ${existingUser[0].name}`);
          } else {
            console.log(`❌ No user found by name: "${customerName}" in tenant: ${tenantId}`);

            // Debug: Show what users actually exist in this tenant
            const allUsers = await db.select({ id: user.id, name: user.name, phone: user.phone })
              .from(user)
              .where(eq(user.tenantId, tenantId))
              .limit(10);

            console.log(`🔍 Debug: First 10 users in tenant ${tenantId}:`, allUsers.map(u => ({
              name: u.name,
              phone: u.phone
            })));
          }
        }
      }

      if (existingUser.length > 0) {
        customerId = existingUser[0].id;
        console.log(`✅ Found existing user: identifier="${customerIdentifier}"`);

        // Backfill the customer's NTN/CNIC from the CSV when the record has none
        if (csvBuyerNTNCNIC && !existingUser[0].buyerNTNCNIC) {
          await db.update(user)
            .set({ buyerNTNCNIC: csvBuyerNTNCNIC, updatedAt: new Date() })
            .where(and(eq(user.id, customerId), eq(user.tenantId, tenantId)));
          existingUser[0].buyerNTNCNIC = csvBuyerNTNCNIC;
          console.log(`✅ Set NTN/CNIC on existing user ${customerId} from CSV`);
        }
      } else {
        // Create new user from first order's customer data
        const firstOrder = customerOrders[0];
        customerId = uuidv4();

        // Use email if provided, otherwise generate one from phone or name
        let userEmail = firstOrder.customerEmail?.trim();
        if (!userEmail) {
          if (customerPhone) {
            userEmail = `user+${customerPhone.replace(/[^0-9]/g, '')}@phone.local`;
          } else if (customerName) {
            userEmail = `user+${customerName.toLowerCase().replace(/[^a-z0-9]/g, '')}@name.local`;
          } else {
            userEmail = `user+${Date.now()}@unknown.local`;
          }
        }

        const userName = customerName || `Customer ${customerPhone || 'Unknown'}`;
        console.log(`🆕 Creating new user: name="${userName}", email="${userEmail}", phone="${customerPhone || 'N/A'}"`);

        const newUser = {
          id: customerId,
          tenantId,
          name: userName,
          email: userEmail,
          phone: customerPhone || null,
          userType: 'customer',
          buyerNTNCNIC: csvBuyerNTNCNIC,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        await db.insert(user).values(newUser);
        console.log(`✅ Successfully created new user with name: "${userName}"`);

        // Initialize loyalty points
        await db.insert(userLoyaltyPoints).values({
          id: uuidv4(),
          userId: customerId,
          totalPointsEarned: 0,
          totalPointsRedeemed: 0,
          availablePoints: 0,
          pendingPoints: 0,
          pointsExpiringSoon: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        console.log(`✅ Created new user: ${customerName || customerPhone || 'Unknown'}`);
      }

      // Create order
      const orderId = uuidv4();
      const firstOrder = customerOrders[0];

      // Always generate a unique order number for database
      const finalOrderNumber = `ORD-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

      // Store the original custom order number from CSV (can be duplicate)
      const customOrderNumberImport = firstOrder.orderNumber?.trim() || null;

      // Collect row numbers for this order
      const rowNumbers = customerOrders.map(order => (order as any).globalRowIndex);

      let subtotal = 0;
      let orderTaxTotal = 0; // Sum of per-unit tax * quantity across items
      const orderItemsToCreate: any[] = [];

      // Sort customer orders by original CSV row number to preserve order
      customerOrders.sort((a, b) => (a as any).globalRowIndex - (b as any).globalRowIndex);

      // Process each order item
      for (let i = 0; i < customerOrders.length; i++) {
        const orderData = customerOrders[i];
        const globalRowIndex = (orderData as any).globalRowIndex;

        // Parse quantity and unit price early for use in validation reporting and error handling
        const quantityFromCSV = orderData.quantity?.trim();
        const parsedQuantity = quantityFromCSV && quantityFromCSV !== '' ? parseInt(quantityFromCSV) : null;

        try {

          // Validate order data
          const validationError = validateOrder(orderData);
          if (validationError) {
            const orderRef = orderData.orderNumber ? ` (Order: ${orderData.orderNumber})` : '';
            result.errors.push({
              row: globalRowIndex,
              identifier: `${customerIdentifier}${orderRef} - ${orderData.productSku}`,
              message: `${validationError}${orderRef}`
            });

            // Add to detailed report
            result.detailedReport!.push({
              row: globalRowIndex,
              status: 'failed',
              action: 'validation_error',
              data: {
                customerEmail: orderData.customerEmail || (customerPhone ? `user+${customerPhone.replace(/[^0-9]/g, '')}@phone.local` : `user+${(customerName || 'unknown').toLowerCase().replace(/[^a-z0-9]/g, '')}@name.local`),
                customOrderNumber: orderData.orderNumber,
                productSku: orderData.productSku,
                productName: orderData.productName,
                quantity: parsedQuantity ?? undefined,
                errorMessage: validationError
              }
            });

            result.failed++;
            continue;
          }

          // Find or create product. When the SKU already exists for this tenant,
          // the matched product is used as a fallback for any CSV columns left blank.
          let productId: string;
          let existingProduct = await db.select({
              id: products.id,
              name: products.name,
              description: products.description,
              price: products.price,
              priceExcludingTax: products.priceExcludingTax,
              priceIncludingTax: products.priceIncludingTax,
              taxAmount: products.taxAmount,
              taxPercentage: products.taxPercentage,
              hsCode: products.hsCode,
              uom: products.uom,
              serialNumber: products.serialNumber,
              listNumber: products.listNumber,
              bcNumber: products.bcNumber,
              lotNumber: products.lotNumber,
              expiryDate: products.expiryDate,
              costPrice: products.costPrice,
              fixedNotifiedValueOrRetailPrice: products.fixedNotifiedValueOrRetailPrice,
              saleType: products.saleType,
              extraTax: products.extraTax,
              furtherTax: products.furtherTax,
              fedPayableTax: products.fedPayableTax,
              discount: products.discount,
            })
            .from(products)
            .where(and(
              eq(products.sku, orderData.productSku.trim()),
              eq(products.tenantId, tenantId)
            ))
            .limit(1);

          const matchedProduct = existingProduct.length > 0 ? existingProduct[0] : null;

          if (matchedProduct) {
            productId = matchedProduct.id;
            console.log(`✅ Found existing product: ${orderData.productSku}`);
          } else {
            // Create new product
            productId = uuidv4();
            const unitPrice = parseNumericValue(orderData.unitPrice) ?? 0;

            const newProduct = {
              id: productId,
              tenantId,
              name: orderData.productName?.trim() || orderData.productSku.trim(),
              slug: `${orderData.productSku.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')}-${productId.substring(0, 8)}`,
              description: null, // Description is now part of product name
              sku: orderData.productSku.trim(),
              price: unitPrice.toFixed(2),
              hsCode: orderData.hsCode?.trim() || null,
              uom: orderData.uom?.trim() || null,
              serialNumber: orderData.serialNumber?.trim() || null,
              listNumber: orderData.listNumber?.trim() || null,
              bcNumber: orderData.bcNumber?.trim() || null,
              lotNumber: orderData.lotNumber?.trim() || null,
              expiryDate: orderData.expiryDate?.trim() || null,
              isActive: true,
              productType: 'simple',
              stockManagementType: 'quantity',
              taxAmount: '0.00',
              taxPercentage: '0.00',
              priceIncludingTax: unitPrice.toFixed(2),
              priceExcludingTax: unitPrice.toFixed(2),
              createdAt: new Date(),
              updatedAt: new Date(),
            };

            await db.insert(products).values(newProduct);
            console.log(`✅ Created new product: ${orderData.productSku}`);
          }

          // Create order item: CSV value wins when present, otherwise fall back to the
          // matched product's stored data (all per-unit values, same as the add-order form).
          const quantity = parsedQuantity; // Use already parsed quantity

          // Numeric product column (decimal columns come back as strings) -> number | null
          const prodNum = (v: string | number | null | undefined): number | null =>
            v === null || v === undefined || v === '' ? null : parseNumericValue(String(v));
          // Positive-only variant for price fields where 0.00 is the schema default, not real data
          const prodPos = (v: string | number | null | undefined): number | null => {
            const n = prodNum(v);
            return n !== null && n > 0 ? n : null;
          };
          // String column: CSV first, then product, else null
          const pick = (csv: string | undefined, prod: string | null | undefined): string | null =>
            csv?.trim() || prod || null;
          const round2 = (n: number) => Math.round(n * 100) / 100;

          // Values supplied by the CSV (null when the column is blank)
          const csvUnitPrice = parseNumericValue(orderData.unitPrice?.trim());
          const csvTaxAmount = parseNumericValue(orderData.taxAmount);
          const csvTaxPercentage = parseNumericValue(orderData.taxPercentage);
          const csvPriceIncludingTax = parseNumericValue(orderData.priceIncludingTax);

          // Unit price (excluding tax)
          const unitPrice: number | null = csvUnitPrice
            ?? prodPos(matchedProduct?.priceExcludingTax)
            ?? prodPos(matchedProduct?.price);
          const priceFromProduct = csvUnitPrice === null;

          const totalPrice = (quantity !== null && unitPrice !== null) ? quantity * unitPrice : 0;

          // Tax fields (per unit). The product's stored tax amount / price-including-tax were
          // computed for the product's own price, so they are only reused when the unit price
          // and percentage also come from the product; otherwise tax is derived from the percentage.
          const taxPercentage = csvTaxPercentage
            ?? prodNum(matchedProduct?.taxPercentage)
            ?? 0;
          const taxAmount = csvTaxAmount
            ?? (priceFromProduct && csvTaxPercentage === null ? prodPos(matchedProduct?.taxAmount) : null)
            ?? (taxPercentage > 0 && unitPrice !== null ? round2(unitPrice * taxPercentage / 100) : 0);
          const priceExcludingTax = unitPrice ?? 0;
          const priceIncludingTax = csvPriceIncludingTax
            ?? (priceFromProduct && csvTaxAmount === null && csvTaxPercentage === null ? prodPos(matchedProduct?.priceIncludingTax) : null)
            ?? round2(priceExcludingTax + taxAmount);

          const costPrice = prodNum(matchedProduct?.costPrice);
          const resolvedProductName = orderData.productName?.trim() || matchedProduct?.name || orderData.productSku.trim();

          subtotal += totalPrice;
          orderTaxTotal += taxAmount * (quantity ?? 0);

          const orderItem = {
            id: uuidv4(),
            orderId: orderId,
            productId: productId,
            productName: resolvedProductName,
            productDescription: matchedProduct?.description || null,
            sku: orderData.productSku.trim(),
            hsCode: pick(orderData.hsCode, matchedProduct?.hsCode),
            uom: pick(orderData.uom, matchedProduct?.uom),
            // CSV Serial Number, else the CSV Item Serial Number (shown as "SRO Item Serial No. (FBR)" on the edit page), else the product's
            serialNumber: orderData.serialNumber?.trim() || orderData.itemSerialNumber?.trim() || matchedProduct?.serialNumber || null,
            listNumber: pick(orderData.listNumber, matchedProduct?.listNumber),
            bcNumber: pick(orderData.bcNumber, matchedProduct?.bcNumber),
            lotNumber: pick(orderData.lotNumber, matchedProduct?.lotNumber),
            expiryDate: pick(orderData.expiryDate, matchedProduct?.expiryDate),
            itemSerialNumber: orderData.itemSerialNumber?.trim() || null,
            sroScheduleNumber: orderData.sroScheduleNumber?.trim() || null,
            quantity: quantity !== null ? quantity : 0,
            price: unitPrice !== null ? unitPrice.toFixed(2) : '0.00',
            costPrice: costPrice !== null ? costPrice.toFixed(2) : null,
            totalPrice: totalPrice.toFixed(2),
            totalCost: costPrice !== null && quantity !== null ? (costPrice * quantity).toFixed(2) : null,
            taxAmount: taxAmount.toFixed(2),
            taxPercentage: taxPercentage.toFixed(2),
            priceIncludingTax: priceIncludingTax.toFixed(2),
            priceExcludingTax: priceExcludingTax.toFixed(2),
            extraTax: (prodNum(matchedProduct?.extraTax) ?? 0).toFixed(2),
            furtherTax: (prodNum(matchedProduct?.furtherTax) ?? 0).toFixed(2),
            fedPayableTax: (prodNum(matchedProduct?.fedPayableTax) ?? 0).toFixed(2),
            discount: (prodNum(matchedProduct?.discount) ?? 0).toFixed(2),
            fixedNotifiedValueOrRetailPrice: (prodNum(matchedProduct?.fixedNotifiedValueOrRetailPrice) ?? 0).toFixed(2),
            saleType: matchedProduct?.saleType || 'Goods at standard rate',
            itemSequence: i + 1, // Item order within the order (1, 2, 3, etc.) - now properly sorted by CSV row order
          };

          orderItemsToCreate.push(orderItem);

          // Add to detailed report (success for this item)
          result.detailedReport!.push({
            row: globalRowIndex,
            status: 'success',
            action: i === 0 ? 'created_order' : 'added_to_order',
            data: {
              customerEmail: existingUser.length > 0 ? existingUser[0].email : (orderData.customerEmail?.trim() || (customerPhone ? `user+${customerPhone.replace(/[^0-9]/g, '')}@phone.local` : `user+${(customerName || 'unknown').toLowerCase().replace(/[^a-z0-9]/g, '')}@name.local`)),
              customOrderNumber: orderData.orderNumber,
              productSku: orderData.productSku,
              productName: resolvedProductName,
              quantity: quantity ?? undefined,
              unitPrice: unitPrice ?? undefined,
              taxAmount: taxAmount,
              taxPercentage: taxPercentage,
              priceIncludingTax: priceIncludingTax,
              priceExcludingTax: priceExcludingTax,
              orderNumber: finalOrderNumber,
              orderId: orderId
            }
          });

        } catch (error: any) {
          const orderRef = orderData.orderNumber ? ` (Order: ${orderData.orderNumber})` : '';
          result.errors.push({
            row: globalRowIndex,
            identifier: `${customerIdentifier}${orderRef} - ${orderData.productSku}`,
            message: `${error.message || 'Unknown error occurred'}${orderRef}`
          });

          // Add to detailed report
          result.detailedReport!.push({
            row: globalRowIndex,
            status: 'failed',
            action: 'processing_error',
            data: {
              customerEmail: orderData.customerEmail || (customerPhone ? `user+${customerPhone.replace(/[^0-9]/g, '')}@phone.local` : `user+${(customerName || 'unknown').toLowerCase().replace(/[^a-z0-9]/g, '')}@name.local`),
              customOrderNumber: orderData.orderNumber,
              productSku: orderData.productSku,
              productName: orderData.productName,
              quantity: parsedQuantity ?? undefined,
              errorMessage: error.message || 'Unknown error occurred'
            }
          });

          result.failed++;
        }
      }

      // Create the order if we have valid items
      if (orderItemsToCreate.length > 0) {
        // Parse addresses (simple parsing)
        const parseBillingAddress = (address: string) => {
          if (!address) return {};
          const parts = address.split(',').map(p => p.trim());
          return {
            billingAddress1: parts[0] || null,
            billingCity: parts[1] || null,
            billingState: parts[2] || null
          };
        };

        const parseShippingAddress = (address: string) => {
          if (!address) return {};
          const parts = address.split(',').map(p => p.trim());
          return {
            shippingAddress1: parts[0] || null,
            shippingCity: parts[1] || null,
            shippingState: parts[2] || null
          };
        };

        const billingAddr = parseBillingAddress(''); // Address fields removed from CSV
        const shippingAddr = parseShippingAddress(''); // Address fields removed from CSV

        const order = {
          id: orderId,
          tenantId,
          orderNumber: finalOrderNumber, // Auto-generated unique order number
          customOrderNumberImport: customOrderNumberImport, // Original order number from CSV
          invoiceRefNo: csvReferenceInvoice, // "Reference Invoice" column from CSV
          scenarioId: csvScenarioId, // "Scenario" column from CSV (FBR scenario ID)
          // Buyer information: CSV NTN/CNIC wins, otherwise carried from the customer record
          buyerNTNCNIC: csvBuyerNTNCNIC || existingUser[0]?.buyerNTNCNIC || null,
          buyerBusinessName: existingUser[0]?.buyerBusinessName || null,
          buyerProvince: existingUser[0]?.buyerProvince || null,
          buyerAddress: existingUser[0]?.buyerAddress || null,
          buyerRegistrationType: existingUser[0]?.buyerRegistrationType || null,
          userId: customerId,
          email: existingUser.length > 0 ? existingUser[0].email : (firstOrder.customerEmail?.trim() || (customerPhone ? `user+${customerPhone.replace(/[^0-9]/g, '')}@phone.local` : `user+${(customerName || 'unknown').toLowerCase().replace(/[^a-z0-9]/g, '')}@name.local`)),
          phone: customerPhone || null,
          status: 'pending', // Default status since removed from CSV
          paymentStatus: 'pending', // Default payment status since removed from CSV
          fulfillmentStatus: 'pending',
          subtotal: subtotal.toFixed(2),
          taxAmount: orderTaxTotal.toFixed(2),
          shippingAmount: '0.00',
          discountAmount: '0.00',
          totalAmount: (subtotal + orderTaxTotal).toFixed(2),
          currency: 'PKR',
          serviceDate: null, // Service date removed from CSV
          serviceTime: null, // Service time removed from CSV  
          notes: null, // Notes removed from CSV
          ...billingAddr,
          ...shippingAddr,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        await db.insert(orders).values(order);

        // Insert order items
        for (const orderItem of orderItemsToCreate) {
          await db.insert(orderItems).values(orderItem);
        }

        result.successful++;
        result.successfulOrders!.push({
          id: orderId,
          orderNumber: finalOrderNumber,
          customOrderNumberImport: customOrderNumberImport,
          customerEmail: existingUser.length > 0 ? existingUser[0].email : (firstOrder.customerEmail?.trim() || (customerPhone ? `user+${customerPhone.replace(/[^0-9]/g, '')}@phone.local` : `user+${(customerName || 'unknown').toLowerCase().replace(/[^a-z0-9]/g, '')}@name.local`)),
          itemCount: orderItemsToCreate.length,
          rowNumbers: rowNumbers
        });

        const customOrderRef = customOrderNumberImport ? ` (Original: ${customOrderNumberImport})` : '';
        console.log(`✅ Created order ${finalOrderNumber}${customOrderRef} with ${orderItemsToCreate.length} items for customer ${customerIdentifier} (Rows: ${rowNumbers.join(', ')})`);
      } else {
        console.log(`⚠️ No valid items found for order ${finalOrderNumber || 'auto-generated'} for customer ${customerIdentifier}`);
      }

    } catch (error: any) {
      // If order creation fails, mark all items for this customer as failed
      customerOrders.forEach((orderData) => {
        const globalRowIndex = (orderData as any).globalRowIndex;
        const orderRef = orderData.orderNumber ? ` (Order: ${orderData.orderNumber})` : '';
        result.errors.push({
          row: globalRowIndex,
          identifier: `${customerIdentifier}${orderRef} - Order Creation`,
          message: `Order creation failed: ${error.message || 'Unknown error occurred'}${orderRef}`
        });
        result.failed++;
      });
    }
  }

  // Log final summary
  const totalOrders = result.successfulOrders?.length || 0;
  const totalItems = orderRows.length;
  const failedItems = result.failed;
  const successfulItems = result.successful;

  console.log(`📊 Order Import Summary:
    - Total items processed: ${totalItems}
    - Orders created: ${totalOrders} 
    - Successful items: ${successfulItems}
    - Failed items: ${failedItems}
    - Average items per order: ${totalOrders > 0 ? (successfulItems / totalOrders).toFixed(1) : 0}`);

  return result;
}
