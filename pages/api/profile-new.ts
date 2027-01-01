import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { maskCompanySecrets } from '../../lib/security/companySecrets';
import { managesAccounts, requireAccountAccess } from '../../lib/auth/accountAccess';
import type { NextApiRequest, NextApiResponse } from 'next'
import pool from '../../lib/db';
import { cors } from '../../lib/cors';


// Local utility function for API responses
function createApiResponse(success: boolean, message: string, data?: any, error?: string) {
  return {
    success,
    message,
    data,
    error,
    timestamp: new Date().toISOString()
  };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Handle CORS
  if (cors(req, res)) {
    return; // Preflight request handled
  }

  if (req.method !== 'GET') {
    return res.status(405).json(
      createApiResponse(false, 'Method not allowed')
    );
  }

  try {
    const { userId, role } = req.query;

    if (!userId || !role || typeof userId !== 'string' || typeof role !== 'string') {
      return res.status(400).json(
        createApiResponse(false, 'Missing userId or role parameter')
      );
    }

    // People open their own profile; Admin, Training Provider and machine keys may open anyone's.
    const caller = (req as AuthedApiRequest).authUser!;
    if (!requireAccountAccess(caller, res, userId)) return;
    // Company Settings carry the company's integration credentials: the roles that manage them only.
    if (role === 'training_provider' && !managesAccounts(caller)) {
      return res.status(403).json(createApiResponse(false, 'Only a Training Provider or Admin can open Company Settings'));
    }

    let profileData = null;

    if (role === 'learner') {
      profileData = await getLearnerProfile(userId);
    } else if (role === 'admin') {
      profileData = await getAdminProfile(userId);
    } else if (role === 'finance') {
      profileData = await getFinanceProfile(userId);
    } else if (role === 'payroll') {
      profileData = await getPayrollProfile(userId);
    } else if (role === 'trainer') {
      profileData = await getTrainerProfile(userId);
    } else if (role === 'training_provider') {
      const company = await getTrainingProviderProfile(userId);
      profileData = company && maskCompanySecrets(company);
    } else {
      return res.status(400).json(
        createApiResponse(false, `Role ${role} not implemented yet`)
      );
    }

    if (!profileData) {
      console.log('❌ No profile found in database for:', { userId, role });
      return res.status(404).json(
        createApiResponse(false, 'Profile not found', null,
          `No ${role} profile found for user ID: ${userId}`)
      );
    }

    return res.status(200).json(
      createApiResponse(true, 'Profile fetched successfully', {
        profile: profileData,
        role: role
      })
    );

  } catch (error) {
    console.error('❌ Database error:', error);
    return res.status(500).json(
      createApiResponse(false, 'Failed to fetch profile', null,
        error instanceof Error ? error.message : 'Unknown error')
    );
  }
}

async function getLearnerProfile(userId: string) {
  console.log('📋 Fetching learner profile for userId:', userId);

  // Use LEFT JOIN to handle multi-role users who may not have learner_profile record yet
  const result = await pool.query(`
    SELECT au.id,
           au.full_name,
           au.email,
           au.secondary_email,
           au.profile_picture_url,
           au.created_at,
           au.updated_at,
           lp.tel,
           lp.nric,
           lp.gender,
           lp.company,
           lp.employment_status,
           lp.nationality,
           lp.ethnicity,
           to_char(lp.dob, 'YYYY-MM-DD') AS dob,
           lp.invoice_url,
           lp.pro_forma_url,
           lp.receipt_url
    FROM app_user au
    LEFT JOIN learner_profile lp ON au.id = lp.user_id
    WHERE au.id = $1
  `, [userId]);

  console.log('📊 Learner query result:', result.rows.length, 'rows found');

  if (result.rows.length === 0) {
    console.log('❌ No user found with ID:', userId);
    return null;
  }

  const profile = result.rows[0];
  console.log('✅ Raw profile data found (learner_profile may be NULL for multi-role users)');

  const formattedProfile = {
    id: profile.id,
    name: profile.full_name,
    email: profile.email,
    secondaryEmail: profile.secondary_email || '',
    loginId: profile.email,
    profilePictureUrl: profile.profile_picture_url,
    tel: profile.tel || '',
    nric: profile.nric || '',
    gender: profile.gender || '',
    company: profile.company || '',
    employmentStatus: profile.employment_status || '',
    nationality: profile.nationality || '',
    ethnicity: profile.ethnicity || '',
    invoice_url: profile.invoice_url || '',
    pro_forma_url: profile.pro_forma_url || '',
    receipt_url: profile.receipt_url || '',
    dob: profile.dob || '',
    created_at: profile.created_at?.toISOString() || new Date().toISOString(),
    updated_at: profile.updated_at?.toISOString() || new Date().toISOString()
  };

  console.log('✨ Formatted learner profile ready');
  return formattedProfile;
}

async function getAdminProfile(userId: string) {
  console.log('👨‍💼 Fetching admin profile for userId:', userId);

  // Use LEFT JOIN to handle multi-role users who may not have admin_profile record yet
  const result = await pool.query(`
    SELECT
        au.id AS user_id,
        au.full_name,
        au.email,
        au.profile_picture_url,
        ap.tel AS telephone
    FROM app_user au
    LEFT JOIN admin_profile ap
        ON ap.user_id = au.id
    WHERE au.id = $1
  `, [userId]);

  console.log('📊 Admin query result:', result.rows.length, 'rows found');

  if (result.rows.length === 0) {
    console.log('❌ No user found with ID:', userId);
    return null;
  }

  const profile = result.rows[0];
  console.log('✅ Admin profile found:', profile.full_name, '(admin_profile may be NULL for multi-role users)');

  return {
    id: profile.user_id,
    name: profile.full_name,
    email: profile.email,
    tel: profile.telephone || '',
    loginId: profile.email,
    profilePictureUrl: profile.profile_picture_url || `https://i.pravatar.cc/150?img=2`,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

async function getFinanceProfile(userId: string) {
  console.log('💰 Fetching finance profile for userId:', userId);

  const result = await pool.query(`
    SELECT
        au.id AS user_id,
        au.full_name,
        au.email,
        au.profile_picture_url,
        fp.tel AS telephone
    FROM app_user au
    LEFT JOIN finance_profile fp
        ON fp.user_id = au.id
    WHERE au.id = $1
  `, [userId]);

  if (result.rows.length === 0) {
    console.log('❌ No user found with ID:', userId);
    return null;
  }

  const profile = result.rows[0];
  console.log('✅ Finance profile found:', profile.full_name);

  return {
    id: profile.user_id,
    name: profile.full_name,
    email: profile.email,
    tel: profile.telephone || '',
    loginId: profile.email,
    profilePictureUrl: profile.profile_picture_url || `https://i.pravatar.cc/150?img=2`,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

async function getPayrollProfile(userId: string) {
  console.log('💵 Fetching payroll profile for userId:', userId);

  const result = await pool.query(`
    SELECT
        au.id AS user_id,
        au.full_name,
        au.email,
        au.profile_picture_url
    FROM app_user au
    WHERE au.id = $1
  `, [userId]);

  if (result.rows.length === 0) {
    console.log('❌ No user found with ID:', userId);
    return null;
  }

  const profile = result.rows[0];
  console.log('✅ Payroll profile found:', profile.full_name);

  return {
    id: profile.user_id,
    name: profile.full_name,
    email: profile.email,
    tel: '',
    loginId: profile.email,
    profilePictureUrl: profile.profile_picture_url || `https://i.pravatar.cc/150?img=2`,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

async function getTrainerProfile(userId: string) {
  console.log('👨‍🏫 Fetching trainer profile for userId:', userId);

  const result = await pool.query(`
    SELECT 
      u.id,
      u.email,
      u.full_name as name,
      u.profile_picture_url,
      u.created_at,
      u.updated_at,
      tp.tel,
      tp.gender,
      tp.trainer_type,
      tp.status,
      tp.linkedin_url,
      tp.cv_url,
      tp.areas_of_expertise,
      tp.work_experience,
      tp.certifications,
      tp.qualifications,
      tp.education
    FROM app_user u
    LEFT JOIN trainer_profile tp ON u.id = tp.user_id
    WHERE u.id = $1
  `, [userId]);

  console.log('📊 Trainer query result:', result.rows.length, 'rows found');

  if (result.rows.length === 0) {
    console.log('❌ No trainer found with ID:', userId);
    return null;
  }

  const profile = result.rows[0];
  console.log('✅ Trainer profile found:', profile.name);

  return {
    id: profile.id,
    name: profile.name,
    email: profile.email,
    loginId: profile.email,
    profilePictureUrl: profile.profile_picture_url || `https://i.pravatar.cc/150?img=3`,
    tel: profile.tel,
    gender: profile.gender,
    trainerType: profile.trainer_type,
    status: profile.status,
    linkedinUrl: profile.linkedin_url,
    cvUrl: profile.cv_url,
    areasOfExpertise: profile.areas_of_expertise,
    workExperience: profile.work_experience,
    certifications: profile.certifications,
    qualifications: profile.qualifications,
    education: profile.education,
    created_at: profile.created_at?.toISOString() || new Date().toISOString(),
    updated_at: profile.updated_at?.toISOString() || new Date().toISOString()
  };
}

async function getTrainingProviderProfile(userId: string) {
  console.log('📋 Fetching training provider profile for userId:', userId);

  // Fetch the training provider profile based on the user's organization membership
  // First, check training_provider_member table to find which organization this user belongs to
  // If not found, fall back to checking if they're directly linked via training_provider.id
  // If still not found, fall back to provider_admin_user table
  console.log('🔍 Looking up user\'s training provider organization...');

  let result = await pool.query(`
    SELECT 
        au.id,
        au.full_name,
        au.email,
        au.profile_picture_url AS profile_image,
        COALESCE(tp.company_logo_url, au.profile_picture_url) AS company_logo,
        tp.company_name,
        tp.company_shortname,
        tp.uen,
        tp.company_address,
        tp.company_email,
        tp.company_tel,
        tp.company_website,
        tp.contact_person_name,
        tp.contact_tel AS telephone,
        tp.pro_forma_template_url AS pro_forma_invoice_template,
        tp.invoice_template_url,
        tp.receipt_template_url,
        tp.certificate_template_url,
        tp.ssg_self_sign_cert_file,
        tp.ssg_private_key_file,
        tp.ssg_encryption_key,
        tp.ssg_app1_cert_file,
        tp.ssg_app1_private_key_file,
        tp.ssg_app1_encryption_key,
        tp.ssg_app3_cert_file,
        tp.ssg_app3_private_key_file,
        tp.ssg_app3_encryption_key,
        tp.ssg_app4_client_id,
        tp.ssg_app4_client_secret,
        tp.ssg_default_app,
        tp.ssg_app_count,
        tp.ssg_app_names,
        tp.sync_google_calendar,
        tp.sync_ms_calendar,
        tp.google_calendar_url,
        tp.ms_calendar_url,
        tp.integrate_google_drive,
        tp.integrate_ms_onedrive,
        tp.email_user,
        tp.google_client_id,
        tp.google_client_secret,
        tp.google_refresh_token,
        tp.google_slides_template_id,
        tp.google_service_account_json,
        tp.certificate_folder_url,
        tp.auto_send_proforma_invoice,
        tp.auto_send_confirm_email,
        tp.auto_send_invoice,
        tp.auto_send_receipt,
        tp.auto_send_certificate,
        tp.auto_send_thankyou_email,
        tp.auto_import_da_from_email,
        tp.auto_enrol_direct_applications,
        tp.auto_generate_qb_invoice,
        tp.auto_add_learner_to_calendar,
        tp.show_lesson_plan_learner_view,
        tp.show_certificate_delivery,
        tp.certificate_delivery_label,
        tp.certificate_delivery_link,
        tp.feedback_form_enabled,
        tp.feedback_form_external_link,
        tp.auto_mask_sensitive_data,
        tp.auto_delete_after_six_months,
        tp.enable_otp_login,
        tp.enable_default_otp,
        tp.default_otp,
        tp.normal_fund_rate,
        tp.enhanced_fund_rate,
        tp.gst_rate,
        tp.gst_register,
        tp.color_scheme AS primary_color,
        tp.id as provider_id,
        tp.force_first_password_change,
        tp.admin_settings,
        'member' as access_type
    FROM app_user au
    INNER JOIN training_provider_member tpm ON au.id = tpm.user_id
    INNER JOIN training_provider tp ON tpm.provider_id = tp.id
    WHERE au.id = $1
  `, [userId]);

  // If not found via member table, check if user IS the training provider (direct ownership)
  if (result.rows.length === 0) {
    console.log('🔍 Not found via member table, checking direct provider ownership...');
    result = await pool.query(`
      SELECT 
          au.id,
          au.full_name,
          au.email,
          au.profile_picture_url AS profile_image,
          COALESCE(tp.company_logo_url, au.profile_picture_url) AS company_logo,
          tp.company_name,
          tp.company_shortname,
          tp.uen,
          tp.company_address,
          tp.company_email,
          tp.company_tel,
          tp.company_website,
          tp.contact_person_name,
          tp.contact_tel AS telephone,
          tp.pro_forma_template_url AS pro_forma_invoice_template,
          tp.invoice_template_url,
          tp.receipt_template_url,
          tp.certificate_template_url,
          tp.ssg_self_sign_cert_file,
          tp.ssg_private_key_file,
          tp.ssg_encryption_key,
          tp.sync_google_calendar,
          tp.sync_ms_calendar,
          tp.integrate_google_drive,
          tp.integrate_ms_onedrive,
          tp.email_user,
          tp.google_client_id,
          tp.google_client_secret,
          tp.google_refresh_token,
          tp.google_slides_template_id,
        tp.google_service_account_json,
        tp.certificate_folder_url,
          tp.auto_send_proforma_invoice,
          tp.auto_send_confirm_email,
          tp.auto_send_invoice,
          tp.auto_send_receipt,
          tp.auto_send_certificate,
          tp.auto_send_thankyou_email,
        tp.auto_import_da_from_email,
        tp.auto_enrol_direct_applications,
        tp.auto_generate_qb_invoice,
        tp.auto_add_learner_to_calendar,
        tp.show_lesson_plan_learner_view,
        tp.show_certificate_delivery,
        tp.certificate_delivery_label,
        tp.certificate_delivery_link,
        tp.feedback_form_enabled,
        tp.feedback_form_external_link,
          tp.auto_mask_sensitive_data,
          tp.auto_delete_after_six_months,
          tp.enable_otp_login,
          tp.enable_default_otp,
          tp.default_otp,
          tp.normal_fund_rate,
          tp.enhanced_fund_rate,
          tp.gst_rate,
          tp.gst_register,
          tp.color_scheme AS primary_color,
          tp.id as provider_id,
          tp.force_first_password_change,
          tp.admin_settings,
          'owner' as access_type
      FROM app_user au
      INNER JOIN training_provider tp ON au.id = tp.id
      WHERE au.id = $1
    `, [userId]);
  }

  // If still not found, check provider_admin_user table (legacy/admin access)
  if (result.rows.length === 0) {
    console.log('🔍 Not found as owner, checking provider_admin_user (legacy admin access)...');
    result = await pool.query(`
      SELECT
          au.id,
          au.full_name,
          au.email,
          au.profile_picture_url AS profile_image,
          COALESCE(tp.company_logo_url, au.profile_picture_url) AS company_logo,
          tp.company_name,
          tp.company_shortname,
          tp.uen,
          tp.company_address,
          tp.company_email,
          tp.company_tel,
          tp.company_website,
          tp.contact_person_name,
          tp.contact_tel AS telephone,
          tp.pro_forma_template_url AS pro_forma_invoice_template,
          tp.invoice_template_url,
          tp.receipt_template_url,
          tp.certificate_template_url,
          tp.ssg_self_sign_cert_file,
          tp.ssg_private_key_file,
          tp.ssg_encryption_key,
          tp.sync_google_calendar,
          tp.sync_ms_calendar,
          tp.integrate_google_drive,
          tp.integrate_ms_onedrive,
          tp.email_user,
          tp.google_client_id,
          tp.google_client_secret,
          tp.google_refresh_token,
          tp.google_slides_template_id,
        tp.google_service_account_json,
        tp.certificate_folder_url,
          tp.auto_send_proforma_invoice,
          tp.auto_send_confirm_email,
          tp.auto_send_invoice,
          tp.auto_send_receipt,
          tp.auto_send_certificate,
          tp.auto_send_thankyou_email,
        tp.auto_import_da_from_email,
        tp.auto_enrol_direct_applications,
        tp.auto_generate_qb_invoice,
        tp.auto_add_learner_to_calendar,
        tp.show_lesson_plan_learner_view,
        tp.show_certificate_delivery,
        tp.certificate_delivery_label,
        tp.certificate_delivery_link,
        tp.feedback_form_enabled,
        tp.feedback_form_external_link,
          tp.auto_mask_sensitive_data,
          tp.auto_delete_after_six_months,
          tp.enable_otp_login,
          tp.enable_default_otp,
          tp.default_otp,
          tp.normal_fund_rate,
          tp.enhanced_fund_rate,
          tp.gst_rate,
          tp.gst_register,
          tp.color_scheme AS primary_color,
          tp.id as provider_id,
          tp.force_first_password_change,
          tp.admin_settings,
          'admin' as access_type
      FROM app_user au
      INNER JOIN provider_admin_user pau ON au.id = pau.user_id
      INNER JOIN training_provider tp ON pau.provider_id = tp.id
      WHERE au.id = $1
    `, [userId]);
  }

  console.log('📊 Training provider query result:', result.rows.length, 'rows found');

  if (result.rows.length === 0) {
    console.log('❌ No training provider profile found for user:', userId);
    console.log('⚠️ User may need to be linked to a training provider organization via training_provider_member table');
    return null;
  }

  const profileData = result.rows[0];
  console.log('✅ Found training provider profile:', profileData.company_name, '(access type:', profileData.access_type + ')');

  // Fetch API keys separately (including selected_model)
  const apiKeyResult = await pool.query(`
    SELECT
        tpa.key_name,
        tpa.key_value,
        tpa.selected_model
    FROM training_provider_api tpa
    WHERE tpa.training_provider_id = $1
  `, [profileData.provider_id]);

  console.log('📊 API keys query result:', apiKeyResult.rows.length, 'keys found');

  // Build API keys and models objects
  const apiKeys: { [key: string]: string } = {};
  const apiKeyModels: { [key: string]: string } = {};
  apiKeyResult.rows.forEach(row => {
    apiKeys[row.key_name] = row.key_value;
    // Allow empty string (None) to be included
    if (row.selected_model !== null && row.selected_model !== undefined) {
      apiKeyModels[row.key_name] = row.selected_model;
    }
  });

  // Safely fetch support_email (column may not exist yet)
  let supportEmail = '';
  try {
    const r = await pool.query(`SELECT support_email FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0 && r.rows[0].support_email) supportEmail = r.rows[0].support_email;
  } catch (e) { /* column doesn't exist yet */ }

  let upcomingClassesThresholdDays = 21;
  let certificateAttendanceThreshold = 60;
  let casThreshold = 70;
  let esThreshold = 40;
  let directApplicationIntakeSize = 50;
  let directApplicationThreshold = 20;
  try {
    const r = await pool.query(`SELECT upcoming_classes_threshold_days, certificate_attendance_threshold, cas_threshold, es_threshold FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    const row = r.rows[0] || {};
    const parsedDays = parseInt(String(row.upcoming_classes_threshold_days || '21'), 10);
    if (!Number.isNaN(parsedDays) && parsedDays > 0) upcomingClassesThresholdDays = parsedDays;
    const parsedCert = parseInt(String(row.certificate_attendance_threshold || '60'), 10);
    if (!Number.isNaN(parsedCert) && parsedCert > 0) certificateAttendanceThreshold = parsedCert;
    const parsedCas = parseInt(String(row.cas_threshold || '70'), 10);
    if (!Number.isNaN(parsedCas) && parsedCas >= 0) casThreshold = parsedCas;
    const parsedEs = parseInt(String(row.es_threshold || '40'), 10);
    if (!Number.isNaN(parsedEs) && parsedEs >= 0) esThreshold = parsedEs;
  } catch (e) { /* columns don't exist yet */ }

  const adminSettings = profileData.admin_settings || {};
  const parsedDaIntake = parseInt(String(adminSettings.directApplicationIntakeSize || '50'), 10);
  if (!Number.isNaN(parsedDaIntake) && parsedDaIntake > 0) directApplicationIntakeSize = parsedDaIntake;
  const parsedDaThreshold = parseInt(String(adminSettings.directApplicationThreshold || '20'), 10);
  if (!Number.isNaN(parsedDaThreshold) && parsedDaThreshold > 0) directApplicationThreshold = parsedDaThreshold;

  // Safely fetch extra integration columns (each group independent so missing columns don't wipe others)
  let refLinks: any = {};
  // Reference links
  try {
    const r = await pool.query(`SELECT master_list_url, tertiary_tms_url, tertiary_fms_url, tertiary_mms_url, tertiary_tpms_url FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // n8n
  try {
    const r = await pool.query(
      `SELECT n8n_host1_url, n8n_host2_url, n8n_finance_webhooks_json, n8n_webhook_timeout_ms FROM training_provider WHERE id = $1`,
      [profileData.provider_id]
    );
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // Tertiary Courses SG (Magento storefront)
  try {
    const r = await pool.query(`SELECT tertiary_courses_sg_url, tertiary_courses_sg_api_key, magento_backend_url FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // MailerLite
  try {
    const r = await pool.query(`SELECT mailerlite_api_key, mailerlite_group_id FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // Hostinger Reach (lead subscriber API on the storefront)
  try {
    const r = await pool.query(`SELECT reach_subscriber_url, reach_subscriber_api_key FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // AI Exam (Tertiary Exams practice-exam registration)
  try {
    const r = await pool.query(`SELECT exams_api_url, exams_api_token FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // LahLah Post (free accounts for learners)
  try {
    const r = await pool.query(`SELECT lahlahpost_api_url, lahlahpost_api_key FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // AI Agent (WhatsApp support widget)
  try {
    const r = await pool.query(`SELECT whatsapp_chat_url FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  try {
    const r = await pool.query(`SELECT trainer_whatsapp_chat_url FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* column doesn't exist yet */ }
  // Cloudflare R2
  try {
    const r = await pool.query(
      `SELECT r2_endpoint, r2_access_key_id, r2_secret_access_key, r2_bucket, r2_public_url FROM training_provider WHERE id = $1`,
      [profileData.provider_id]
    );
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // SMTP
  try {
    const r = await pool.query(
      `SELECT smtp_enabled, smtp_host, smtp_port, smtp_secure, smtp_auth, smtp_user, smtp_password, smtp_from FROM training_provider WHERE id = $1`,
      [profileData.provider_id]
    );
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // Google Drive extras
  try {
    const r = await pool.query(`SELECT trainer_profile_image_url, google_drive_folder_id FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }
  // QuickBooks
  try {
    const r = await pool.query(`SELECT qbo_oauth_redirect_uri FROM training_provider WHERE id = $1`, [profileData.provider_id]);
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* column doesn't exist */ }
  // OpenClaw / Orion
  try {
    const r = await pool.query(
      `SELECT openclaw_mode, openclaw_gateway_url, openclaw_local_gateway_url, openclaw_hooks_path, openclaw_agent_id, openclaw_callback_url FROM training_provider WHERE id = $1`,
      [profileData.provider_id]
    );
    if (r.rows.length > 0) refLinks = { ...refLinks, ...r.rows[0] };
  } catch (e) { /* columns don't exist */ }

  // Virtual Meeting provider + Zoom connection (tolerant of pre-migration DBs)
  let virtualMeetingProvider: 'google_meet' | 'zoom' | 'teams' = 'google_meet';
  let zoomClientId = '';
  let zoomClientSecret = '';
  let zoomRedirectUri = '';
  let zoomScopes = '';
  let zoomConnected = false;
  let zoomUserEmail = '';
  try {
    const r = await pool.query(
      `SELECT virtual_meeting_provider, zoom_oauth_client_id, zoom_oauth_client_secret, zoom_oauth_redirect_uri, zoom_oauth_scopes, zoom_oauth_refresh_token, zoom_user_email
       FROM training_provider WHERE id = $1`,
      [profileData.provider_id]
    );
    const v = r.rows[0]?.virtual_meeting_provider;
    if (v === 'zoom' || v === 'teams') virtualMeetingProvider = v;
    zoomClientId = r.rows[0]?.zoom_oauth_client_id || '';
    zoomClientSecret = r.rows[0]?.zoom_oauth_client_secret || '';
    zoomRedirectUri = r.rows[0]?.zoom_oauth_redirect_uri || '';
    zoomScopes = r.rows[0]?.zoom_oauth_scopes || '';
    zoomConnected = !!r.rows[0]?.zoom_oauth_refresh_token;
    zoomUserEmail = r.rows[0]?.zoom_user_email || '';
  } catch (e) { /* column doesn't exist yet */ }

  // Parse color scheme - now returning as string instead of object
  let colorScheme;
  try {
    if (profileData.primary_color) {
      // Try to parse as JSON first (for backward compatibility)
      const parsed = JSON.parse(profileData.primary_color);
      colorScheme = parsed.primary || parsed; // Extract primary if it's an object, otherwise use as-is
    } else {
      colorScheme = '#3B82F6'; // Default color as string
    }
  } catch (e) {
    // If JSON parsing fails, treat as direct color string
    colorScheme = profileData.primary_color || '#3B82F6';
  }

  return {
    id: profileData.id,
    name: profileData.full_name,
    email: profileData.email,
    loginId: profileData.email,
    profilePictureUrl: profileData.profile_image,
    companyName: profileData.company_name || '',
    companyShortname: profileData.company_shortname || '',
    uen: profileData.uen || '',
    companyAddress: profileData.company_address || '',
    companyEmail: profileData.company_email || '',
    companyTel: profileData.company_tel || '',
    companyWebsite: profileData.company_website || '',
    companyLogoUrl: profileData.company_logo || profileData.profile_image,
    contactPerson: {
      name: profileData.contact_person_name || '',
      email: supportEmail || profileData.company_email || '',
      tel: profileData.telephone || ''
    },
    apiKeys: apiKeys,
    apiKeyModels: apiKeyModels,
    invoiceTemplateUrl: profileData.invoice_template_url || '',
    receiptTemplateUrl: profileData.receipt_template_url || '',
    certificateTemplateUrl: profileData.certificate_template_url || '',
    proFormaInvoiceTemplateUrl: profileData.pro_forma_invoice_template || '',
    ssgCertFile: profileData.ssg_self_sign_cert_file || '',
    ssgPrivateKeyFile: profileData.ssg_private_key_file || '',
    ssgEncryptionKey: profileData.ssg_encryption_key || '',
    ssgApp1CertFile: profileData.ssg_app1_cert_file || '',
    ssgApp1PrivateKeyFile: profileData.ssg_app1_private_key_file || '',
    ssgApp1EncryptionKey: profileData.ssg_app1_encryption_key || '',
    ssgApp3CertFile: profileData.ssg_app3_cert_file || '',
    ssgApp3PrivateKeyFile: profileData.ssg_app3_private_key_file || '',
    ssgApp3EncryptionKey: profileData.ssg_app3_encryption_key || '',
    ssgApp4ClientId: profileData.ssg_app4_client_id || '',
    ssgApp4ClientSecret: profileData.ssg_app4_client_secret || '',
    ssgDefaultApp: profileData.ssg_default_app || 'app2',
    ssgAppCount: typeof profileData.ssg_app_count === 'number' ? profileData.ssg_app_count : 1,
    ssgAppNames: profileData.ssg_app_names || {},
    integrations: {
      syncGoogleCalendar: profileData.sync_google_calendar || false,
      googleCalendarUrl: profileData.google_calendar_url || '',
      googleDrive: profileData.integrate_google_drive || false,
      microsoftOneDrive: profileData.integrate_ms_onedrive || false,
      emailUser: profileData.email_user || '',
      googleClientId: profileData.google_client_id || '',
      googleClientSecret: profileData.google_client_secret || '',
      googleRefreshToken: profileData.google_refresh_token || '',
      googleSlidesTemplateId: profileData.google_slides_template_id || '',
      googleServiceAccountJson: profileData.google_service_account_json || '',
      virtualMeetingProvider,
      zoomClientId,
      zoomClientSecret,
      zoomRedirectUri,
      zoomScopes,
      zoomConnected,
      zoomUserEmail,
      trainerProfileImageUrl: refLinks.trainer_profile_image_url || '',
      googleDriveFolderId: refLinks.google_drive_folder_id || '',
      qboRedirectUri: refLinks.qbo_oauth_redirect_uri || '',
      certificateFolderUrl: profileData.certificate_folder_url || '',
      masterListUrl: refLinks.master_list_url || '',
      tertiaryTmsUrl: refLinks.tertiary_tms_url || '',
      tertiaryFmsUrl: refLinks.tertiary_fms_url || '',
      tertiaryMmsUrl: refLinks.tertiary_mms_url || '',
      tertiaryTpmsUrl: refLinks.tertiary_tpms_url || '',
      n8nHost1Url: refLinks.n8n_host1_url || '',
      n8nHost2Url: refLinks.n8n_host2_url || '',
      n8nFinanceWebhooksJson: refLinks.n8n_finance_webhooks_json || '',
      n8nWebhookTimeoutMs: refLinks.n8n_webhook_timeout_ms || '',
      tertiaryCoursesSgUrl: refLinks.tertiary_courses_sg_url || refLinks.magento_backend_url || '',
      tertiaryCoursesSgApiKey: refLinks.tertiary_courses_sg_api_key || '',
      mailerliteApiKey: refLinks.mailerlite_api_key || '',
      mailerliteGroupId: refLinks.mailerlite_group_id || '',
      reachSubscriberUrl: refLinks.reach_subscriber_url || '',
      reachSubscriberApiKey: refLinks.reach_subscriber_api_key || '',
      examsApiUrl: refLinks.exams_api_url || '',
      examsApiToken: refLinks.exams_api_token || '',
      lahlahPostApiUrl: refLinks.lahlahpost_api_url || '',
      lahlahPostApiKey: refLinks.lahlahpost_api_key || '',
      whatsappChatUrl: refLinks.whatsapp_chat_url || '',
      trainerWhatsappChatUrl: refLinks.trainer_whatsapp_chat_url || '',
      r2Endpoint: refLinks.r2_endpoint || '',
      r2AccessKeyId: refLinks.r2_access_key_id || '',
      r2SecretAccessKey: refLinks.r2_secret_access_key || '',
      r2Bucket: refLinks.r2_bucket || '',
      r2PublicUrl: refLinks.r2_public_url || '',
      smtpEnabled: refLinks.smtp_enabled === true,
      smtpHost: refLinks.smtp_host || '',
      smtpPort: refLinks.smtp_port ? String(refLinks.smtp_port) : '',
      smtpSecure: refLinks.smtp_secure || 'tls',
      smtpAuth: refLinks.smtp_auth || 'login',
      smtpUser: refLinks.smtp_user || '',
      smtpPassword: refLinks.smtp_password || '',
      smtpFrom: refLinks.smtp_from || '',
      openClawMode: refLinks.openclaw_mode || 'live',
      openClawGatewayUrl: refLinks.openclaw_gateway_url || '',
      openClawLocalGatewayUrl: refLinks.openclaw_local_gateway_url || '',
      openClawHooksPath: refLinks.openclaw_hooks_path || '',
      openClawAgentId: refLinks.openclaw_agent_id || '',
      openClawCallbackUrl: refLinks.openclaw_callback_url || '',
    },
    adminSettings: {
      autoSendProFormaInvoice: profileData.auto_send_proforma_invoice || false,
      autoSendConfirmationEmail: profileData.auto_send_confirm_email || false,
      autoSendInvoiceOnGrantSuccess: profileData.auto_send_invoice || false,
      autoSendReceiptOnPayment: profileData.auto_send_receipt || false,
      autoSendCertificateOnCompletion: profileData.auto_send_certificate || false,
      autoSendThankYouEmail: profileData.auto_send_thankyou_email || false,
      autoImportDaFromEmail: profileData.auto_import_da_from_email || false,
      autoEnrolDirectApplications: profileData.auto_enrol_direct_applications || false,
      autoGenerateQbInvoice: profileData.auto_generate_qb_invoice || false,
      autoAddLearnerToCalendar: profileData.auto_add_learner_to_calendar || false,
      showLessonPlanLearnerView: profileData.show_lesson_plan_learner_view || false,
      showCertificateDelivery: profileData.show_certificate_delivery || false,
      certificateDeliveryLabel: profileData.certificate_delivery_label || 'TP Course Evaluation',
      certificateDeliveryLink: profileData.certificate_delivery_link || 'https://goo.gl/R2eumq',
      feedbackFormEnabled: profileData.feedback_form_enabled || false,
      feedbackFormExternalLink: profileData.feedback_form_external_link || '',
      upcomingClassesThresholdDays,
      certificateAttendanceThreshold,
      directApplicationIntakeSize,
      directApplicationThreshold,
      casThreshold,
      esThreshold,
    },
    securitySettings: {
      autoMaskSensitiveData: profileData.auto_mask_sensitive_data || false,
      sanitiseAfterMonths: profileData.sanitise_after_months ?? 6,
      autoDeleteAfter6Months: profileData.auto_delete_after_six_months || false,
      enableOtpLogin: profileData.enable_otp_login || false,
      enableDefaultOtp: profileData.enable_default_otp || false,
      defaultOtpValue: profileData.default_otp || '',
      forceFirstPasswordChange: profileData.force_first_password_change || false
    },
    fundingSettings: {
      normalFunding: (profileData.normal_fund_rate as 50 | 70) || 70,
      enhancedFunding: profileData.enhanced_fund_rate || 90,
      gstRate: profileData.gst_rate || 8.0,
      isGstRegistered: profileData.gst_register || false,
      gstRegistrationNumber: profileData.gst_registration_number || profileData.uen || '',
    },
    colorScheme: colorScheme,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

export default withAuth(handler);
